import { Injectable, Optional, NotFoundException, BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { destination } from '../notifications/destinations';
import { recordAudit } from '../common/utils/audit.util';
import { CreateMetricDto, UpdateMetricDto, UpsertLabServiceDto, UpdateLabServiceDto } from './quality.dto';
import { slugify, clean, normaliseMetricShape, publicMetric } from './quality.util';

// A laboratory's own test configuration (Milestone 6A).
// Every query is scoped to the caller's agencyId. indicativePrice is returned
// ONLY from here (the owning laboratory) and from admin views, never from the
// public catalogue or any seller-facing endpoint.
@Injectable()
export class LabServicesService {
  constructor(private readonly prisma: PrismaService, @Optional() private readonly notifications?: NotificationsService) {}

  // Milestone 6B: administrators are told when a laboratory proposes or resubmits a metric (best effort).
  private async tellAdmins(title: string, body: string) {
    if (!this.notifications) return;
    const admins: any[] = await this.prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } });
    await Promise.all(admins.map((a) => this.notifications!.notify({ userId: a.id, type: NotificationType.TESTING_UPDATE, title, body, data: destination('/admin', { tab: 'settings' }) })));
  }

  private async agency(userId: string) {
    const a = await this.prisma.testingAgencyProfile.findUnique({ where: { userId } });
    if (!a) throw new ForbiddenException('Register your testing agency first');
    return a;
  }

  private shape(s: any) {
    const m = s.metric;
    return {
      id: s.id, cropId: s.cropId, cropName: s.crop?.name, stageId: s.stageId, stageName: s.stage?.name ?? null,
      metric: { ...publicMetric(m), status: m.status },
      method: s.method, indicativePrice: s.indicativePrice === null || s.indicativePrice === undefined ? null : Number(s.indicativePrice),
      isActive: s.isActive,
      // Only visible to buyers once the metric is approved AND the lab keeps it switched on.
      available: s.isActive && m.status === 'APPROVED' && m.isActive,
    };
  }

  async listMine(userId: string) {
    await this.agency(userId);
    const rows = await this.prisma.labTestService.findMany({
      where: { agencyId: userId },
      include: { crop: true, stage: true, metric: true },
      orderBy: [{ crop: { name: 'asc' } }, { createdAt: 'asc' }],
    });
    return rows.map((r: any) => this.shape(r));
  }

  // Metrics a lab can pick for a crop: the approved suggested set plus its own not-yet-approved submissions.
  async catalogueFor(userId: string, cropSlug: string) {
    await this.agency(userId);
    const crop = await this.prisma.crop.findUnique({ where: { slug: cropSlug }, include: { stages: { where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }] } } });
    if (!crop || !crop.isActive) throw new NotFoundException('Crop not found');
    const [links, own, configured] = await Promise.all([
      this.prisma.cropMetric.findMany({ where: { cropId: crop.id, metric: { status: 'APPROVED', isActive: true } }, include: { metric: true }, orderBy: [{ sortOrder: 'asc' }] }),
      this.prisma.qualityMetric.findMany({ where: { submittedById: userId, status: { not: 'REJECTED' } } }),
      this.prisma.labTestService.findMany({ where: { agencyId: userId, cropId: crop.id }, select: { metricId: true, stageId: true } }),
    ]);
    const cfg = (id: string) => configured.filter((c: any) => c.metricId === id).map((c: any) => c.stageId);
    const seen = new Set<string>();
    const metrics = [...links.map((l: any) => l.metric), ...own].filter((m: any) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
      .map((m: any) => ({ ...publicMetric(m), status: m.status, configuredStageIds: cfg(m.id) }));
    return { crop: { id: crop.id, name: crop.name, slug: crop.slug }, stages: crop.stages.map((s: any) => ({ id: s.id, name: s.name })), metrics };
  }

  async upsertService(userId: string, dto: UpsertLabServiceDto) {
    await this.agency(userId);
    const crop = await this.prisma.crop.findUnique({ where: { id: dto.cropId } });
    if (!crop || !crop.isActive) throw new BadRequestException('Choose an active crop');
    if (dto.stageId) {
      const stage = await this.prisma.cropStage.findUnique({ where: { id: dto.stageId } });
      if (!stage || stage.cropId !== crop.id || !stage.isActive) throw new BadRequestException('That stage does not belong to this crop');
    }
    const metric = await this.prisma.qualityMetric.findUnique({ where: { id: dto.metricId } });
    const usable = metric && ((metric.status === 'APPROVED' && metric.isActive) || (metric.submittedById === userId && metric.status !== 'REJECTED'));
    if (!usable) throw new BadRequestException('This metric is not available. Propose it for approval first.');

    const stageId = dto.stageId ?? null;
    const existing = await this.prisma.labTestService.findFirst({ where: { agencyId: userId, cropId: crop.id, metricId: metric!.id, stageId } });
    const data: Record<string, any> = {};
    if (dto.method !== undefined) data.method = clean(dto.method) ?? null;
    if (dto.indicativePrice !== undefined) data.indicativePrice = dto.indicativePrice;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    let row: any;
    if (existing) {
      row = await this.prisma.labTestService.update({ where: { id: existing.id }, data, include: { crop: true, stage: true, metric: true } });
      await recordAudit(this.prisma, userId, 'LAB_SERVICE_UPDATED', 'LabTestService', existing.id, { crop: crop.name, metric: metric!.name });
    } else {
      try {
        row = await this.prisma.labTestService.create({ data: { agencyId: userId, cropId: crop.id, metricId: metric!.id, stageId, ...data }, include: { crop: true, stage: true, metric: true } });
      } catch (e: any) {
        if (e?.code === 'P2002') throw new ConflictException('You already offer this test');
        throw e;
      }
      await recordAudit(this.prisma, userId, 'LAB_SERVICE_CREATED', 'LabTestService', row.id, { crop: crop.name, metric: metric!.name });
    }
    return this.shape(row);
  }

  async updateService(userId: string, id: string, dto: UpdateLabServiceDto) {
    await this.agency(userId);
    const s = await this.prisma.labTestService.findFirst({ where: { id, agencyId: userId } });
    if (!s) throw new NotFoundException('Service not found');
    const data: Record<string, any> = {};
    if (dto.method !== undefined) data.method = clean(dto.method) ?? null;
    if (dto.indicativePrice !== undefined) data.indicativePrice = dto.indicativePrice;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    const row = await this.prisma.labTestService.update({ where: { id }, data, include: { crop: true, stage: true, metric: true } });
    await recordAudit(this.prisma, userId, 'LAB_SERVICE_UPDATED', 'LabTestService', id, { changed: Object.keys(data) });
    return this.shape(row);
  }

  async removeService(userId: string, id: string) {
    await this.agency(userId);
    const s = await this.prisma.labTestService.findFirst({ where: { id, agencyId: userId } });
    if (!s) throw new NotFoundException('Service not found');
    await this.prisma.labTestService.delete({ where: { id } });
    await recordAudit(this.prisma, userId, 'LAB_SERVICE_REMOVED', 'LabTestService', id, {});
    return { ok: true };
  }

  // ── propose / amend metrics ──────────────────────────────────────────────
  async myMetrics(userId: string) {
    await this.agency(userId);
    const rows = await this.prisma.qualityMetric.findMany({ where: { submittedById: userId }, orderBy: { createdAt: 'desc' } });
    return rows.map((m: any) => ({ ...publicMetric(m), status: m.status, reviewNote: m.reviewNote, reviewedAt: m.reviewedAt, createdAt: m.createdAt }));
  }

  async submitMetric(userId: string, dto: CreateMetricDto) {
    await this.agency(userId);
    const name = clean(dto.name)!;
    const slug = slugify(name);
    if (!slug) throw new BadRequestException('Metric name is not valid');
    const dup = await this.prisma.qualityMetric.findFirst({ where: { OR: [{ slug }, { name: { equals: name, mode: 'insensitive' } }] } });
    if (dup) {
      throw new ConflictException(
        dup.status === 'APPROVED'
          ? `"${dup.name}" already exists in the approved list — select it instead of proposing a new one.`
          : `A metric called "${dup.name}" has already been proposed (${dup.status.toLowerCase().replace('_', ' ')}).`,
      );
    }
    const shape = normaliseMetricShape(dto.valueType, dto.unit, dto.allowedValues);
    if (dto.valueType === 'QUALITATIVE' && shape.allowedValues.length === 0) { /* free-text qualitative is allowed */ }
    const m = await this.prisma.qualityMetric.create({
      data: { name, slug, valueType: dto.valueType, ...shape, description: clean(dto.description) ?? null, status: 'PENDING_REVIEW', submittedById: userId },
    });
    await recordAudit(this.prisma, userId, 'QUALITY_METRIC_SUBMITTED', 'QualityMetric', m.id, { name, unit: shape.unit });
    await this.tellAdmins('New test metric to review', `A laboratory proposed "${name}". Review it in Settings → Quality Testing.`);
    return { ...publicMetric(m), status: m.status };
  }

  // Edit own metric while it is still pending, or after the admin asked for changes / rejected it.
  async amendMetric(userId: string, id: string, dto: UpdateMetricDto) {
    await this.agency(userId);
    const m = await this.prisma.qualityMetric.findFirst({ where: { id, submittedById: userId } });
    if (!m) throw new NotFoundException('Metric not found');
    if (m.status === 'APPROVED') throw new BadRequestException('Approved metrics are managed by the administrator');
    const data: Record<string, any> = { status: 'PENDING_REVIEW', reviewNote: null };
    if (dto.name !== undefined) {
      const name = clean(dto.name)!;
      const dup = await this.prisma.qualityMetric.findFirst({ where: { id: { not: id }, OR: [{ slug: slugify(name) }, { name: { equals: name, mode: 'insensitive' } }] } });
      if (dup) throw new ConflictException(`A metric called "${dup.name}" already exists`);
      data.name = name;
    }
    const type = dto.valueType ?? m.valueType;
    Object.assign(data, normaliseMetricShape(type, dto.unit !== undefined ? dto.unit : m.unit, dto.allowedValues !== undefined ? dto.allowedValues : m.allowedValues), { valueType: type });
    if (dto.description !== undefined) data.description = clean(dto.description) ?? null;
    const row = await this.prisma.qualityMetric.update({ where: { id }, data });
    await recordAudit(this.prisma, userId, 'QUALITY_METRIC_RESUBMITTED', 'QualityMetric', id, { name: row.name });
    await this.tellAdmins('Test metric resubmitted', `A laboratory amended and resubmitted "${row.name}" for review.`);
    return { ...publicMetric(row), status: row.status };
  }
}
