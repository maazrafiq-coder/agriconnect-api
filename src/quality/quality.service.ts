import { Injectable, Optional, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { NotificationType } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { destination } from '../notifications/destinations';
import { PrismaService } from '../prisma/prisma.service';
import { recordAudit } from '../common/utils/audit.util';
import { CreateMetricDto, UpdateMetricDto, ReviewMetricDto, CreateCropDto, UpdateCropDto, CreateStageDto, UpdateStageDto, MergeMetricDto } from './quality.dto';
import { slugify, clean, normaliseMetricShape, publicMetric } from './quality.util';
import { DEFAULT_METRICS, DEFAULT_CROPS, isAuctionRequired } from './quality-catalogue.data';

// Crop / stage / metric master data (Milestone 6A). Nothing here touches
// TestingRequest rows: history keeps its own copy of what was requested.
@Injectable()
export class QualityService {
  constructor(private readonly prisma: PrismaService, @Optional() private readonly notifications?: NotificationsService) {}

  // Milestone 6B: tell the proposing laboratory what the administrator decided (best effort).
  private async tellLab(labId: string | null | undefined, title: string, body: string) {
    if (!labId || !this.notifications) return;
    await this.notifications.notify({ userId: labId, type: NotificationType.TESTING_UPDATE, title, body, data: destination('/testing-portal', { tab: 'services' }) });
  }

  // ── public reads (no prices anywhere in this class) ──────────────────────
  async listCrops() {
    const crops = await this.prisma.crop.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { stages: { where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] } },
    });
    return crops.map((c: any) => ({
      id: c.id, name: c.name, slug: c.slug, cropGroup: c.cropGroup, categorySlug: c.categorySlug,
      stages: c.stages.map((s: any) => ({ id: s.id, name: s.name })),
    }));
  }

  async cropMetrics(slug: string) {
    const crop = await this.prisma.crop.findUnique({ where: { slug } });
    if (!crop || !crop.isActive) throw new NotFoundException('Crop not found');
    const links = await this.prisma.cropMetric.findMany({
      where: { cropId: crop.id, metric: { status: 'APPROVED', isActive: true } },
      include: { metric: true },
      orderBy: [{ sortOrder: 'asc' }],
    });
    return { crop: { id: crop.id, name: crop.name, slug: crop.slug }, metrics: links.map((l: any) => publicMetric(l.metric)) };
  }

  // ── admin: crops & stages ────────────────────────────────────────────────
  adminCrops() {
    return this.prisma.crop.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        stages: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] },
        metrics: { select: { metricId: true } },
        _count: { select: { labServices: true } },
      },
    });
  }

  async createCrop(dto: CreateCropDto, actorId?: string) {
    const name = clean(dto.name)!;
    const slug = slugify(name);
    if (!slug) throw new BadRequestException('Crop name is not valid');
    const dup = await this.prisma.crop.findFirst({ where: { OR: [{ slug }, { name: { equals: name, mode: 'insensitive' } }] } });
    if (dup) throw new ConflictException(`"${dup.name}" already exists`);
    const created = await this.prisma.crop.create({
      data: { name, slug, cropGroup: clean(dto.cropGroup)!.toUpperCase().replace(/\s+/g, '_'), categorySlug: clean(dto.categorySlug)?.toLowerCase() ?? null, sortOrder: dto.sortOrder ?? 0 },
    });
    await recordAudit(this.prisma, actorId, 'CROP_CREATED', 'Crop', created.id, { name });
    return created;
  }

  async updateCrop(id: string, dto: UpdateCropDto, actorId?: string) {
    const crop = await this.prisma.crop.findUnique({ where: { id } });
    if (!crop) throw new NotFoundException('Crop not found');
    const data: Record<string, any> = {};
    if (dto.name !== undefined) {
      const name = clean(dto.name)!;
      const dup = await this.prisma.crop.findFirst({ where: { id: { not: id }, name: { equals: name, mode: 'insensitive' } } });
      if (dup) throw new ConflictException(`"${dup.name}" already exists`);
      data.name = name; // slug stays stable so links and stored references keep working
    }
    if (dto.cropGroup !== undefined) data.cropGroup = clean(dto.cropGroup)!.toUpperCase().replace(/\s+/g, '_');
    if (dto.categorySlug !== undefined) data.categorySlug = clean(dto.categorySlug)?.toLowerCase() ?? null;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    const updated = await this.prisma.crop.update({ where: { id }, data });
    await recordAudit(this.prisma, actorId, 'CROP_UPDATED', 'Crop', id, { before: { name: crop.name, isActive: crop.isActive }, after: data });
    return updated;
  }

  async createStage(cropId: string, dto: CreateStageDto, actorId?: string) {
    const crop = await this.prisma.crop.findUnique({ where: { id: cropId } });
    if (!crop) throw new NotFoundException('Crop not found');
    const name = clean(dto.name)!;
    const dup = await this.prisma.cropStage.findFirst({ where: { cropId, name: { equals: name, mode: 'insensitive' } } });
    if (dup) throw new ConflictException(`"${dup.name}" already exists for ${crop.name}`);
    const created = await this.prisma.cropStage.create({ data: { cropId, name, sortOrder: dto.sortOrder ?? 0 } });
    await recordAudit(this.prisma, actorId, 'CROP_STAGE_CREATED', 'CropStage', created.id, { crop: crop.name, name });
    return created;
  }

  async updateStage(id: string, dto: UpdateStageDto, actorId?: string) {
    const stage = await this.prisma.cropStage.findUnique({ where: { id } });
    if (!stage) throw new NotFoundException('Stage not found');
    const data: Record<string, any> = {};
    if (dto.name !== undefined) {
      const name = clean(dto.name)!;
      const dup = await this.prisma.cropStage.findFirst({ where: { cropId: stage.cropId, id: { not: id }, name: { equals: name, mode: 'insensitive' } } });
      if (dup) throw new ConflictException(`"${dup.name}" already exists for this crop`);
      data.name = name;
    }
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    const updated = await this.prisma.cropStage.update({ where: { id }, data });
    await recordAudit(this.prisma, actorId, 'CROP_STAGE_UPDATED', 'CropStage', id, { before: { name: stage.name, isActive: stage.isActive }, after: data });
    return updated;
  }

  // ── admin: metric master list ────────────────────────────────────────────
  async adminMetrics(status?: string) {
    const rows = await this.prisma.qualityMetric.findMany({
      where: status ? { status: status as any } : undefined,
      orderBy: [{ status: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
      include: { crops: { select: { cropId: true } }, _count: { select: { labServices: true } } },
    });
    const submitterIds = Array.from(new Set(rows.map((r: any) => r.submittedById).filter(Boolean))) as string[];
    const users: any[] = submitterIds.length
      ? await this.prisma.testingAgencyProfile.findMany({ where: { userId: { in: submitterIds } }, select: { userId: true, name: true } })
      : [];
    const labName = new Map(users.map((u) => [u.userId, u.name]));
    return rows.map((r: any) => ({ ...r, submittedByName: r.submittedById ? labName.get(r.submittedById) ?? null : null }));
  }

  private async assertNameFree(name: string, exceptId?: string) {
    const slug = slugify(name);
    const dup = await this.prisma.qualityMetric.findFirst({
      where: { ...(exceptId ? { id: { not: exceptId } } : {}), OR: [{ slug }, { name: { equals: name, mode: 'insensitive' } }] },
    });
    if (dup) throw new ConflictException(`A metric named "${dup.name}" already exists (${dup.status.toLowerCase().replace('_', ' ')})`);
    return slug;
  }

  async createMetric(dto: CreateMetricDto, actorId?: string) {
    const name = clean(dto.name)!;
    const slug = await this.assertNameFree(name);
    if (!slug) throw new BadRequestException('Metric name is not valid');
    const shape = normaliseMetricShape(dto.valueType, dto.unit, dto.allowedValues);
    const created = await this.prisma.qualityMetric.create({
      data: { name, slug, valueType: dto.valueType, ...shape, description: clean(dto.description) ?? null, status: 'APPROVED', reviewedById: actorId ?? null, reviewedAt: new Date() },
    });
    await recordAudit(this.prisma, actorId, 'QUALITY_METRIC_CREATED', 'QualityMetric', created.id, { name, unit: shape.unit });
    return created;
  }

  async updateMetric(id: string, dto: UpdateMetricDto, actorId?: string) {
    const m = await this.prisma.qualityMetric.findUnique({ where: { id }, include: { _count: { select: { labServices: true } } } });
    if (!m) throw new NotFoundException('Metric not found');
    const data: Record<string, any> = {};
    const type = dto.valueType ?? m.valueType;
    const unitChanging = (dto.unit !== undefined && (clean(dto.unit) ?? null) !== m.unit) || type !== m.valueType;
    if (m.status === 'APPROVED' && unitChanging && (m as any)._count.labServices > 0) {
      // Laboratories already price tests against this unit and past reports may use it.
      throw new ConflictException('This metric is already in use by laboratories. Changing its unit or type would alter what they offer — create a new metric instead.');
    }
    if (dto.name !== undefined) { data.name = clean(dto.name)!; await this.assertNameFree(data.name, id); }
    if (dto.description !== undefined) data.description = clean(dto.description) ?? null;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.valueType !== undefined || dto.unit !== undefined || dto.allowedValues !== undefined) {
      Object.assign(data, normaliseMetricShape(type, dto.unit !== undefined ? dto.unit : m.unit, dto.allowedValues !== undefined ? dto.allowedValues : m.allowedValues), { valueType: type });
    }
    const updated = await this.prisma.qualityMetric.update({ where: { id }, data });
    await recordAudit(this.prisma, actorId, 'QUALITY_METRIC_UPDATED', 'QualityMetric', id, { before: { name: m.name, unit: m.unit, isActive: m.isActive }, after: data });
    return updated;
  }

  async reviewMetric(id: string, action: 'approve' | 'reject' | 'request-changes', dto: ReviewMetricDto, actorId?: string) {
    const m = await this.prisma.qualityMetric.findUnique({ where: { id } });
    if (!m) throw new NotFoundException('Metric not found');
    if (m.status !== 'PENDING_REVIEW') throw new BadRequestException('Only metrics awaiting review can be reviewed');
    const note = clean(dto.note);
    if (action !== 'approve' && !note) throw new BadRequestException('Please add a note so the laboratory knows why');

    const data: Record<string, any> = { reviewedById: actorId ?? null, reviewedAt: new Date(), reviewNote: note ?? null };
    if (action === 'approve') {
      // The administrator defines the standardised name and unit at approval time.
      const name = clean(dto.name) ?? m.name;
      if (name !== m.name) await this.assertNameFree(name, id);
      const type = dto.valueType ?? m.valueType;
      Object.assign(data, normaliseMetricShape(type, dto.unit !== undefined ? dto.unit : m.unit, dto.allowedValues ?? m.allowedValues), { valueType: type, name, status: 'APPROVED', isActive: true });
      if (dto.description !== undefined) data.description = clean(dto.description) ?? null;
    } else {
      data.status = action === 'reject' ? 'REJECTED' : 'CHANGES_REQUESTED';
    }
    const updated = await this.prisma.qualityMetric.update({ where: { id }, data });
    await recordAudit(this.prisma, actorId, `QUALITY_METRIC_${action.toUpperCase().replace('-', '_')}`, 'QualityMetric', id, { name: m.name, note, standardisedName: data.name, unit: data.unit });

    // Milestone 6B
    const finalName = updated.name ?? m.name;
    if (action === 'approve') {
      const linked = await this.linkApprovedMetricToCrops(id, m.submittedById, dto.cropIds);
      await this.tellLab(m.submittedById, `Test approved: ${finalName}`, `"${finalName}" is now on the approved list${linked ? ` and suggested for ${linked} crop${linked === 1 ? '' : 's'}` : ''}. Buyers can choose it for the tests you offer.${note ? ` Note: ${note}` : ''}`);
    } else if (action === 'reject') {
      // A rejected metric must not stay on offer: switch the proposing lab's services for it off.
      await this.prisma.labTestService.updateMany({ where: { metricId: id }, data: { isActive: false } });
      await this.tellLab(m.submittedById, `Test not approved: ${m.name}`, `The administrator did not approve "${m.name}". Reason: ${note}`);
    } else {
      await this.tellLab(m.submittedById, `Changes requested: ${m.name}`, `Please amend "${m.name}" and resubmit it. ${note}`);
    }
    return updated;
  }

  // Suggest the approved metric for the crops given by the admin plus those where the proposer already offered it.
  private async linkApprovedMetricToCrops(metricId: string, submitterId: string | null, adminCropIds: string[] = []) {
    const fromServices: any[] = submitterId ? await this.prisma.labTestService.findMany({ where: { agencyId: submitterId, metricId } }) : [];
    const wanted = Array.from(new Set([...adminCropIds, ...fromServices.map((s) => s.cropId)]));
    if (!wanted.length) return 0;
    const crops: any[] = await this.prisma.crop.findMany({ where: { id: { in: wanted } } });
    if (adminCropIds.some((c) => !crops.some((x) => x.id === c))) throw new BadRequestException('One of the chosen crops does not exist');
    let added = 0;
    for (const c of crops) {
      const exists = await this.prisma.cropMetric.findFirst({ where: { cropId: c.id, metricId } });
      if (exists) continue;
      const last: any[] = await this.prisma.cropMetric.findMany({ where: { cropId: c.id } });
      await this.prisma.cropMetric.create({ data: { cropId: c.id, metricId, sortOrder: last.length } });
      added++;
    }
    return added;
  }

  // Milestone 6B: a laboratory proposed something that already exists under another name. Fold it into the
  // approved metric: the lab's services move over (duplicates dropped), the proposal is closed as REJECTED
  // with a pointer to the target, and the lab is told. Past requests are untouched (they snapshot metrics).
  async mergeMetric(id: string, dto: MergeMetricDto, actorId?: string) {
    const m: any = await this.prisma.qualityMetric.findUnique({ where: { id } });
    if (!m) throw new NotFoundException('Metric not found');
    if (!['PENDING_REVIEW', 'CHANGES_REQUESTED'].includes(m.status)) throw new BadRequestException('Only a proposal awaiting review can be merged');
    if (dto.targetMetricId === id) throw new BadRequestException('Choose a different metric to merge into');
    const target: any = await this.prisma.qualityMetric.findUnique({ where: { id: dto.targetMetricId } });
    if (!target || target.status !== 'APPROVED' || !target.isActive) throw new BadRequestException('The target must be an active approved metric');
    if (target.valueType !== m.valueType) throw new BadRequestException('The two metrics measure different kinds of value (numeric vs descriptive), so they cannot be merged');

    const services: any[] = await this.prisma.labTestService.findMany({ where: { metricId: id } });
    let moved = 0; let dropped = 0;
    for (const s of services) {
      const dup = await this.prisma.labTestService.findFirst({ where: { agencyId: s.agencyId, cropId: s.cropId, stageId: s.stageId ?? null, metricId: target.id } });
      if (dup) { await this.prisma.labTestService.delete({ where: { id: s.id } }); dropped++; }
      else { await this.prisma.labTestService.update({ where: { id: s.id }, data: { metricId: target.id } }); moved++; }
    }
    const note = clean(dto.note);
    const reviewNote = `Merged into the existing metric "${target.name}".${note ? ` ${note}` : ''}`;
    const updated = await this.prisma.qualityMetric.update({ where: { id }, data: { status: 'REJECTED', isActive: false, mergedIntoId: target.id, reviewNote, reviewedById: actorId ?? null, reviewedAt: new Date() } });
    await recordAudit(this.prisma, actorId, 'QUALITY_METRIC_MERGED', 'QualityMetric', id, { name: m.name, into: target.name, intoId: target.id, servicesMoved: moved, servicesDropped: dropped });
    await this.tellLab(m.submittedById, `Test merged: ${m.name}`, `"${m.name}" already exists as "${target.name}". Your tests were moved to it${dropped ? ` (${dropped} duplicate${dropped === 1 ? '' : 's'} removed)` : ''}.`);
    return { ...updated, servicesMoved: moved, servicesDropped: dropped };
  }

  // Replace the approved metrics suggested for a crop.
  async setCropMetrics(cropId: string, metricIds: string[], actorId?: string) {
    const crop = await this.prisma.crop.findUnique({ where: { id: cropId } });
    if (!crop) throw new NotFoundException('Crop not found');
    const ids = Array.from(new Set(metricIds));
    const found = await this.prisma.qualityMetric.findMany({ where: { id: { in: ids }, status: 'APPROVED' }, select: { id: true } });
    if (found.length !== ids.length) throw new BadRequestException('Only approved metrics can be assigned to a crop');
    // M2: a measurement that auction certificates must include keeps that rule when the list is edited.
    const required = new Set((await this.prisma.cropMetric.findMany({ where: { cropId, auctionRequired: true }, select: { metricId: true } }))?.map((r) => r.metricId));
    await this.prisma.$transaction([
      this.prisma.cropMetric.deleteMany({ where: { cropId } }),
      this.prisma.cropMetric.createMany({ data: ids.map((metricId, i) => ({ cropId, metricId, sortOrder: i, auctionRequired: required.has(metricId) })) }),
    ]);
    await recordAudit(this.prisma, actorId, 'CROP_METRICS_SET', 'Crop', cropId, { crop: crop.name, count: ids.length });
    return { cropId, metricIds: ids };
  }

  // ── additive seeding (admin-triggered or via prisma/seed.ts) ─────────────
  // Creates what is missing; never overwrites or removes anything.
  async seedDefaults(actorId?: string) {
    const out = { metrics: 0, crops: 0, stages: 0, links: 0 };
    const metricId = new Map<string, string>();
    for (const [i, [slug, name, valueType, unit, allowed]] of DEFAULT_METRICS.entries()) {
      let row = await this.prisma.qualityMetric.findUnique({ where: { slug } });
      if (!row) {
        row = await this.prisma.qualityMetric.create({ data: { slug, name, valueType, unit, allowedValues: allowed ?? [], status: 'APPROVED', sortOrder: i } });
        out.metrics++;
      }
      metricId.set(slug, row.id);
    }
    for (const [ci, c] of DEFAULT_CROPS.entries()) {
      let crop = await this.prisma.crop.findUnique({ where: { slug: c.slug } });
      if (!crop) {
        crop = await this.prisma.crop.create({ data: { slug: c.slug, name: c.name, cropGroup: c.group, categorySlug: c.category, sortOrder: ci } });
        out.crops++;
      }
      for (const [si, sname] of c.stages.entries()) {
        const ex = await this.prisma.cropStage.findFirst({ where: { cropId: crop.id, name: sname } });
        if (!ex) { await this.prisma.cropStage.create({ data: { cropId: crop.id, name: sname, sortOrder: si } }); out.stages++; }
      }
      // Only seed links for a crop that has none yet, so an admin's curated list is respected.
      const existing = await this.prisma.cropMetric.count({ where: { cropId: crop.id } });
      if (existing === 0) {
        const data = c.metrics.map((s, i) => ({ cropId: crop!.id, metricId: metricId.get(s)!, sortOrder: i, auctionRequired: isAuctionRequired(c.slug, s) })).filter((d) => d.metricId);
        await this.prisma.cropMetric.createMany({ data, skipDuplicates: true });
        out.links += data.length;
      }
    }
    await recordAudit(this.prisma, actorId, 'QUALITY_CATALOGUE_SEEDED', 'Crop', undefined, out);
    return out;
  }
}
