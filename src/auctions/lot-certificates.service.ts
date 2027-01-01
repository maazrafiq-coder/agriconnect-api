// Official quality certificates for one warehouse lot. The seller asks an approved laboratory to test the lot, the laboratory
// quotes, samples, tests and reports as usual, then issues a certificate that copies one version of its report.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { LotCertificate, NotificationType, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../common/storage/storage.service';
import { StockService } from '../stock/stock.service';
import { destination } from '../notifications/destinations';
import { recordAudit } from '../common/utils/audit.util';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { renderPdfDocument, pdfDate } from '../common/pdf/pdf.util';
import { AuctionConfigService } from './auction-config.service';
import { CertificateStatusDto, IssueCertificateDto, LotTestDto } from './auctions.dto';
import { ResultRow } from './auction-rules.util';

type Db = Prisma.TransactionClient | PrismaService;
const DAY = 86_400_000;
export const OPEN_CASES = ['INSPECTION', 'DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW'] as const;

@Injectable()
export class LotCertificatesService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService, private storage: StorageService, private stock: StockService, private config: AuctionConfigService) {}

  // ─── THE RULE ─────────────────────────────────────────────────────────────
  /** Measurements a certificate must contain before this crop can be auctioned. */
  async requiredMetrics(db: Db, cropId: string) {
    const rows = await db.cropMetric.findMany({ where: { cropId, auctionRequired: true, metric: { isActive: true, status: 'APPROVED' } }, include: { metric: true }, orderBy: { sortOrder: 'asc' } });
    return rows.map((r) => ({ id: r.metric.id, name: r.metric.name, unit: r.metric.unit, valueType: r.metric.valueType as string }));
  }

  /** Why this certificate cannot be relied on right now, or null when it is good. Checked at submission, approval, start and award. */
  async problem(db: Db, certificateId: string | null | undefined, need: { receiptId: string; tons: Prisma.Decimal; until?: Date }): Promise<string | null> {
    if (!certificateId) return 'A valid laboratory certificate for these goods is required.';
    const c = await db.lotCertificate.findUnique({ where: { id: certificateId }, include: { lab: { include: { user: { select: { isActive: true, kycStatus: true } } } }, receipt: { select: { status: true, expiryDate: true } } } });
    if (!c) return 'The laboratory certificate was not found.';
    if (c.receiptId !== need.receiptId) return 'This certificate belongs to different goods.';
    if (c.status !== 'VALID') return `Certificate ${c.certificateNumber} was ${c.status === 'REVOKED' ? 'revoked' : 'suspended'}.`;
    if (c.validUntil <= (need.until ?? new Date())) return `Certificate ${c.certificateNumber} expires on ${pdfDate(c.validUntil)}, which is too early.`;
    if (!c.lab.isActive || !c.lab.isVerified || !c.lab.user.isActive || c.lab.user.kycStatus !== 'APPROVED') return 'The laboratory that issued this certificate is no longer approved.';
    if (c.certifiedTons.lt(need.tons)) return `Certificate ${c.certificateNumber} covers ${c.certifiedTons} tons, less than the ${need.tons} tons offered.`;
    if (c.receipt.status === 'UNDER_LIEN') return 'These goods are pledged to a bank and cannot be auctioned until the bank releases them.';
    if (c.receipt.status !== 'ACTIVE') return 'The warehouse receipt for these goods is no longer active.';
    const latest = await db.testingReport.findFirst({ where: { requestId: c.requestId }, orderBy: { version: 'desc' }, select: { version: true } });
    if ((latest?.version ?? 0) !== c.reportVersion) return `The laboratory corrected its report after issuing certificate ${c.certificateNumber}. Ask it for a new certificate.`;
    const results = c.results as unknown as ResultRow[];
    const missing = (await this.requiredMetrics(db, c.cropId)).filter((m) => !results.some((r) => r.metricId === m.id));
    if (missing.length) return `The certificate does not include: ${missing.map((m) => m.name).join(', ')}.`;
    const disputed = await db.qualityCase.count({ where: { award: { certificateId }, OR: [{ status: { in: ['DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW'] } }, { decision: 'VOID' }] } });
    return disputed ? `Certificate ${c.certificateNumber} is disputed in a quality case.` : null;
  }

  // ─── SELLER: ORDER A TEST FOR A LOT ───────────────────────────────────────
  /** Laboratories that can certify a crop: approved, verified and offering every required measurement. */
  async labsFor(cropId: string, exclude: string[] = [], metricIds?: string[]) {
    const required = metricIds ?? (await this.requiredMetrics(this.prisma, cropId)).map((m) => m.id);
    const services = await this.prisma.labTestService.findMany({
      where: { cropId, isActive: true, metric: { status: 'APPROVED', isActive: true }, agency: { isActive: true, isVerified: true, user: { isActive: true, kycStatus: 'APPROVED' } }, agencyId: { notIn: exclude } },
      include: { metric: true, agency: { select: { userId: true, name: true, city: true, province: true, accreditations: true, turnaroundHours: true } } },
    });
    const labs = new Map<string, any>();
    for (const s of services) {
      const lab = labs.get(s.agencyId) ?? { agencyId: s.agencyId, name: s.agency.name, city: s.agency.city, province: s.agency.province, accreditations: s.agency.accreditations, turnaroundHours: s.agency.turnaroundHours, metrics: [] };
      if (!lab.metrics.some((m: any) => m.id === s.metricId)) lab.metrics.push({ id: s.metric.id, name: s.metric.name, unit: s.metric.unit, valueType: s.metric.valueType });
      labs.set(s.agencyId, lab);
    }
    return [...labs.values()].filter((l) => required.every((id) => l.metrics.some((m: any) => m.id === id)));
  }

  async requestTest(userId: string, dto: LotTestDto, key?: string) {
    await this.config.requireEnabled();
    if (key) {
      const again = await this.prisma.testingRequest.findUnique({ where: { requesterId_clientRequestId: { requesterId: userId, clientRequestId: key } } });
      if (again) return { id: again.id, requestNumber: again.requestNumber };
    }
    const receipt = await this.prisma.warehouseReceipt.findUnique({ where: { id: dto.receiptId }, include: { warehouse: { select: { name: true, address: true, city: true } } } });
    if (!receipt || receipt.ownerId !== userId) throw new NotFoundException('Receipt not found');
    if (receipt.status !== 'ACTIVE') throw new BadRequestException(receipt.status === 'UNDER_LIEN' ? 'These goods are pledged to a bank, so they cannot be certified for an auction until the bank releases them.' : 'This receipt is no longer active.');
    const when = new Date(dto.preferredDate);
    if (when.getTime() < Date.now()) throw new BadRequestException('Choose a sample collection date in the future.');
    const crop = await this.prisma.crop.findUnique({ where: { id: dto.cropId }, include: { stages: true } });
    if (!crop?.isActive) throw new BadRequestException('Choose a crop from the list.');
    const stage = dto.stageId ? crop.stages.find((s) => s.id === dto.stageId) : null;
    if (dto.stageId && !stage) throw new BadRequestException('That stage does not belong to this crop.');
    const required = await this.requiredMetrics(this.prisma, crop.id);
    if (!required.length) throw new BadRequestException(`AgriConnect has not opened auctions for ${crop.name} yet.`);
    const lab = (await this.labsFor(crop.id)).find((l) => l.agencyId === dto.agencyId);
    if (!lab) throw new BadRequestException('That laboratory cannot certify this crop. Choose another one.');
    const metricIds = [...new Set([...required.map((m) => m.id), ...dto.metricIds])];
    const metrics = metricIds.map((id) => lab.metrics.find((m: any) => m.id === id));
    if (metrics.some((m) => !m)) throw new BadRequestException('One or more selected tests are not offered by this laboratory.');
    const position = await this.stock.position(this.prisma, receipt.id);
    return this.createTest({
      requesterId: userId, agencyId: dto.agencyId, metrics, cropId: crop.id, stageName: stage?.name, receiptId: receipt.id, when, key, notes: dto.notes,
      location: `${receipt.warehouse.name}, ${receipt.warehouse.address}, ${receipt.warehouse.city}`,
      snapshot: { name: receipt.commodity, variety: receipt.variety, crop: crop.name, unit: 'Ton', listedQuantity: Number(position.balance), listingRef: receipt.receiptNumber, purpose: 'LOT_CERTIFICATE' },
      title: 'Lot certification requested', body: `Please quote for testing ${crop.name} on warehouse receipt ${receipt.receiptNumber}. Your laboratory must take the sample itself.`,
    });
  }

  /** Every test for an auction is sampled by the laboratory itself, then follows the normal quotation and report steps. */
  async createTest(p: { requesterId: string; agencyId: string; metrics: any[]; cropId: string; stageName?: string | null; receiptId?: string; orderId?: string; when: Date; location: string; notes?: string; snapshot: any; title: string; body: string; key?: string }, db: Db = this.prisma) {
    const make = async (tx: Prisma.TransactionClient) => {
      const row = await tx.testingRequest.create({
        data: {
          requestNumber: `TMP-${randomUUID()}`, clientRequestId: p.key ?? null, requesterId: p.requesterId, agencyId: p.agencyId, receiptId: p.receiptId, orderId: p.orderId, cropId: p.cropId, stageName: p.stageName ?? null,
          servicesRequested: p.metrics.map((m) => m.name), requestedMetrics: p.metrics, productSnapshot: p.snapshot, sampleLocation: p.location, scheduledDate: p.when, sampleArrangedBy: 'LAB', notes: p.notes, fee: 0, status: 'REQUESTED', forwardedAt: new Date(),
        },
      });
      return tx.testingRequest.update({ where: { id: row.id }, data: { requestNumber: formatDocumentNumber('TST', row.requestSeq, row.createdAt) } });
    };
    const created = db === this.prisma ? await this.prisma.$transaction(make) : await make(db as Prisma.TransactionClient);
    await this.notifications.notify({ userId: p.agencyId, type: NotificationType.TESTING_UPDATE, title: p.title, body: p.body, data: destination('/testing-portal', { tab: 'requests', entityType: 'testing', entityId: created.id }) });
    return { id: created.id, requestNumber: created.requestNumber };
  }

  // ─── LABORATORY ───────────────────────────────────────────────────────────
  async labView(labId: string) {
    const [requests, certificates] = await Promise.all([
      this.prisma.testingRequest.findMany({
        where: { agencyId: labId, receiptId: { not: null }, status: { notIn: ['CANCELLED', 'LAB_REJECTED'] } }, orderBy: { createdAt: 'desc' }, take: 100,
        include: { receipt: { select: { receiptNumber: true, commodity: true, variety: true, warehouse: { select: { name: true, city: true } } } }, reports: { orderBy: { version: 'desc' }, take: 1, select: { version: true, submittedAt: true } }, certificates: { select: { reportVersion: true } } },
      }),
      this.prisma.lotCertificate.findMany({ where: { labId }, orderBy: { issuedAt: 'desc' }, take: 100, include: { receipt: { select: { receiptNumber: true } } } }),
    ]);
    return {
      requests: requests.map((r) => ({
        id: r.id, requestNumber: r.requestNumber, status: r.status, receipt: r.receipt, scheduledDate: r.scheduledDate, lotTons: (r.productSnapshot as any)?.listedQuantity ?? null,
        reportVersion: r.reports[0]?.version ?? null, reportedAt: r.reports[0]?.submittedAt ?? null, certified: !!r.reports[0] && r.certificates.some((c) => c.reportVersion === r.reports[0].version),
      })),
      certificates: certificates.map((c) => this.shape(c)), maxDays: (await this.config.get()).certificateMaxDays,
    };
  }

  async issue(labId: string, dto: IssueCertificateDto) {
    const lab = await this.prisma.testingAgencyProfile.findUnique({ where: { userId: labId } });
    if (!lab?.isActive || !lab.isVerified) throw new ForbiddenException('AgriConnect must verify your laboratory before it can issue certificates.');
    const r = await this.prisma.testingRequest.findUnique({ where: { id: dto.requestId }, include: { receipt: true } });
    if (!r || r.agencyId !== labId || !r.receiptId || !r.receipt || !r.cropId) throw new NotFoundException('Request not found');
    if (r.status !== 'COMPLETED') throw new BadRequestException('Submit the test report before issuing the certificate.');
    const { certificateMaxDays } = await this.config.get();
    const now = Date.now(), sampledAt = new Date(dto.sampledAt), validUntil = new Date(dto.validUntil);
    if (sampledAt.getTime() > now || sampledAt < new Date(r.createdAt.getTime() - DAY)) throw new BadRequestException('The sampling date must be between the request date and today.');
    if (validUntil.getTime() <= now || validUntil.getTime() > now + certificateMaxDays * DAY) throw new BadRequestException(`The certificate can be valid for up to ${certificateMaxDays} days from today.`);
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "testing_requests" WHERE "id" = ${r.id} FOR UPDATE`; // a correction waits, or is seen here
      const report = await tx.testingReport.findFirst({ where: { requestId: r.id }, orderBy: { version: 'desc' } });
      if (!report || !Array.isArray(report.results)) throw new BadRequestException('The report has no measured results to certify.');
      const pos = await this.stock.lock(tx, r.receiptId!);
      if (new Prisma.Decimal(dto.certifiedTons).gt(pos.balance)) throw new BadRequestException(`Only ${pos.balance} tons of this lot are in the warehouse.`);
      const missing = (await this.requiredMetrics(tx, r.cropId!)).filter((m) => !(report.results as any[]).some((x) => x.metricId === m.id));
      if (missing.length) throw new BadRequestException(`These measurements are required on a certificate: ${missing.map((m) => m.name).join(', ')}.`);
      const c = await tx.lotCertificate.create({
        data: {
          receiptId: r.receiptId!, requestId: r.id, reportVersion: report.version, labId, labName: lab.name, labAccreditations: lab.accreditations, cropId: r.cropId!, variety: dto.variety.trim(), stageName: r.stageName,
          certifiedTons: dto.certifiedTons, results: report.results as any, sampledAt, validUntil,
        },
      }).catch((e: any) => { throw e?.code === 'P2002' ? new ConflictException('A certificate was already issued for this version of the report.') : e; });
      return tx.lotCertificate.update({ where: { id: c.id }, data: { certificateNumber: formatDocumentNumber('LQC', c.certificateSeq, c.issuedAt) } });
    });
    await recordAudit(this.prisma, labId, 'lot_certificate_issued', 'lot_certificate', created.id, { number: created.certificateNumber, receiptId: r.receiptId });
    await this.notifications.notify({ userId: r.requesterId, type: NotificationType.TESTING_UPDATE, title: 'Lot certificate issued', body: `${lab.name} issued ${created.certificateNumber} for receipt ${r.receipt.receiptNumber}. You can now auction these goods.`, data: destination('/seller', { tab: 'auctions' }) });
    return this.shape(created);
  }

  /** The issuing laboratory or an administrator. A revoked certificate stays revoked. */
  async setStatus(user: { id: string; role: string }, id: string, dto: CertificateStatusDto) {
    const c = await this.prisma.lotCertificate.findUnique({ where: { id }, include: { receipt: { select: { ownerId: true } } } });
    if (!c || (user.role !== 'ADMIN' && c.labId !== user.id)) throw new NotFoundException('Certificate not found');
    if (c.status === 'REVOKED') throw new BadRequestException('This certificate was revoked. Issue a new one instead.');
    if (c.status === dto.status) return this.shape(c);
    const r = await this.prisma.lotCertificate.updateMany({ where: { id, status: c.status }, data: { status: dto.status, statusReason: dto.reason.trim(), statusChangedAt: new Date(), statusChangedById: user.id } });
    if (!r.count) throw new ConflictException('This certificate just changed. Refresh and try again.');
    await recordAudit(this.prisma, user.id, 'lot_certificate_status', 'lot_certificate', id, { status: dto.status, reason: dto.reason.trim() });
    await this.notifications.notify({ userId: c.receipt.ownerId, type: NotificationType.TESTING_UPDATE, title: `Certificate ${dto.status === 'VALID' ? 'restored' : dto.status.toLowerCase()}`, body: `${c.certificateNumber}: ${dto.reason.trim()}`, data: destination('/seller', { tab: 'auctions' }) });
    return this.shape(await this.prisma.lotCertificate.findUniqueOrThrow({ where: { id } }));
  }

  // ─── VIEWS ────────────────────────────────────────────────────────────────
  async mine(userId: string) {
    const [certificates, requests] = await Promise.all([
      this.prisma.lotCertificate.findMany({ where: { receipt: { ownerId: userId } }, orderBy: { issuedAt: 'desc' }, take: 100, include: { receipt: { select: { receiptNumber: true } } } }),
      this.prisma.testingRequest.findMany({ where: { requesterId: userId, receiptId: { not: null } }, orderBy: { createdAt: 'desc' }, take: 50, include: { agency: { select: { name: true } }, receipt: { select: { receiptNumber: true } } } }),
    ]);
    return {
      certificates: await Promise.all(certificates.map(async (c) => ({ ...this.shape(c), problem: await this.problem(this.prisma, c.id, { receiptId: c.receiptId, tons: new Prisma.Decimal(0) }) }))),
      requests: requests.map((r) => ({ id: r.id, requestNumber: r.requestNumber, status: r.status, lab: r.agency.name, receiptNumber: r.receipt?.receiptNumber, scheduledDate: r.scheduledDate })),
    };
  }

  shape(c: LotCertificate & { receipt?: { receiptNumber: string } | any }) {
    return {
      id: c.id, certificateNumber: c.certificateNumber, receiptId: c.receiptId, receiptNumber: c.receipt?.receiptNumber, cropId: c.cropId, variety: c.variety, stageName: c.stageName, labName: c.labName, labAccreditations: c.labAccreditations,
      certifiedTons: Number(c.certifiedTons), results: c.results as unknown as ResultRow[], sampledAt: c.sampledAt, issuedAt: c.issuedAt, validUntil: c.validUntil, status: c.status, statusReason: c.statusReason,
    };
  }

  /** The certificate as a PDF, plus the laboratory's own report file. For the owner, the laboratory, staff, and anyone viewing a published auction. */
  async document(user: { id: string; role: string }, id: string) {
    const c = await this.prisma.lotCertificate.findUnique({ where: { id }, include: { receipt: { include: { warehouse: true } }, request: { select: { requestNumber: true } } } });
    if (!c) throw new NotFoundException('Certificate not found');
    if (!(c.receipt.ownerId === user.id || c.labId === user.id || user.role === 'ADMIN' || user.role === 'MODERATOR')) {
      const [published, offered] = await Promise.all([
        this.prisma.auction.count({ where: { certificateId: id, status: { notIn: ['DRAFT', 'SUBMITTED', 'REJECTED'] } } }),
        this.prisma.auctionBid.count({ where: { certificateId: id, auction: { creatorId: user.id, status: { notIn: ['SCHEDULED', 'LIVE'] } } } }), // a buyer sees offered lots once the auction has closed
      ]);
      if (!published && !offered) throw new NotFoundException('Certificate not found');
    }
    const pdf = await renderPdfDocument({
      documentTitle: 'LOT QUALITY CERTIFICATE', documentNumber: c.certificateNumber!, issuedAt: c.issuedAt, fromLines: [c.labName, ...c.labAccreditations.slice(0, 3)], fromLabel: 'Issued by',
      toLines: [`Warehouse receipt ${c.receipt.receiptNumber}`, `${c.receipt.warehouse.name}, ${c.receipt.warehouse.city}`], toLabel: 'Goods certified',
      meta: [['Commodity', `${c.receipt.commodity} (${c.variety})`], ...(c.stageName ? [['Stage', c.stageName] as [string, string]] : []), ['Certified quantity', `${c.certifiedTons} tons`], ['Sample taken', pdfDate(c.sampledAt)], ['Valid until', pdfDate(c.validUntil)], ['Test request', `${c.request.requestNumber}, report version ${c.reportVersion}`], ['Status', c.status === 'VALID' ? 'Valid' : c.status === 'REVOKED' ? 'Revoked' : 'Suspended']],
      lineItems: (c.results as any[]).map((r) => ({ label: `${r.name}: ${r.value}${r.unit ? ` ${r.unit}` : ''}${r.remark ? ` (${r.remark})` : ''}` })),
      footerNote: 'This certificate applies only to the warehouse lot named above. The laboratory took the sample itself.',
    });
    const key = `lot-certificates/${c.id}-${c.status.toLowerCase()}.pdf`;
    await this.storage.putObject(key, pdf, 'application/pdf');
    const report = await this.prisma.testingReport.findUnique({ where: { requestId_version: { requestId: c.requestId, version: c.reportVersion } }, select: { fileKey: true, fileName: true } });
    return { url: await this.storage.getPresignedUrl(key, 300), fileName: `${c.certificateNumber}.pdf`, report: report?.fileKey ? { url: await this.storage.getPresignedUrl(report.fileKey, 300), fileName: report.fileName ?? 'report' } : null };
  }
}
