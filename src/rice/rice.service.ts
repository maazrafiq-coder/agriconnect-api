// Rice scans: create, analyse in the background, history, sharing on listings and auctions, report, and photo deletion.
// A scan is indicative. It is never written to laboratory tables, so it can never act as a certificate.
import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { NotificationType, Prisma, RiceScan } from '@prisma/client';
import { detectUploadMime } from '../common/utils/file-signature.util';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { destination } from '../notifications/destinations';
import { IdlePause } from '../common/utils/idle-pause.util';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { recordAudit } from '../common/utils/audit.util';
import { renderPdfDocument } from '../common/pdf/pdf.util';
import { ProductsService } from '../products/products.service';
import { PUBLISHED } from '../auctions/auctions.service';
import { todayPk } from '../loans/loan-math.util';
import { AnalysisError, RiceClaudeService } from './rice-claude.service';
import { RiceConfigService } from './rice-config.service';
import { CreateRiceScanDto, LinkRiceScanDto } from './rice.dto';
import { ANALYZER_VERSION, Assessment, cleanAssessment, DISCLAIMER, measurementText, Measurement, readMeasurement, Results, SAMPLE, scoreOf, stripJpeg, workOut } from './rice.util';

const DAY = 86_400_000;
const STUCK_MINUTES = 15;
export const MAX_IMAGE_BYTES = 3.5 * 1024 * 1024; // Claude accepts 5 MB once encoded
const live = { where: { removedAt: null }, include: { product: { select: { id: true, name: true } }, auction: { select: { id: true, title: true, auctionNumber: true } } } } as const;

@Injectable()
export class RiceService {
  private readonly logger = new Logger(RiceService.name);
  private readonly idle = new IdlePause();
  constructor(private prisma: PrismaService, private storage: StorageService, private notifications: NotificationsService, private config: RiceConfigService, private claude: RiceClaudeService) {}

  // ─── NEW SCAN ─────────────────────────────────────────────────────────────
  private usedToday(db: Prisma.TransactionClient | PrismaService, userId: string) {
    return db.riceScan.count({ where: { userId, countsToLimit: true, createdAt: { gte: new Date(+todayPk() - 5 * 3600_000) } } });
  }

  async create(userId: string, dto: CreateRiceScanDto, file: { buffer?: Buffer } | undefined, key?: string) {
    const again = key && (await this.prisma.riceScan.findUnique({ where: { userId_clientRequestId: { userId, clientRequestId: key } } }));
    if (again) return this.get(userId, again.id);
    const cfg = await this.config.requireOpen();
    this.idle.wake();
    if (!file?.buffer?.length) throw new BadRequestException('Attach a photo of the rice.');
    if (file.buffer.length > MAX_IMAGE_BYTES) throw new BadRequestException('The photo is too large. It must be 3.5 MB or smaller.');
    if (detectUploadMime(file.buffer) !== 'image/jpeg') throw new BadRequestException('Only JPG photos can be analysed.');
    const measurement = readMeasurement(dto.measurement);
    const image = stripJpeg(file.buffer), id = randomUUID(), imageKey = `rice-scans/${id}.jpg`;
    await this.storage.putObject(imageKey, image, 'image/jpeg');
    let scan: RiceScan;
    try {
      scan = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`; // two scans sent together cannot both take the last place
        if (await tx.riceScan.count({ where: { userId, status: 'PROCESSING' } })) throw new ConflictException('Your last scan is still being analysed. Wait for it to finish.');
        if ((await this.usedToday(tx, userId)) >= cfg.dailyLimit) throw new HttpException(`You have used today's ${cfg.dailyLimit} scans. Try again tomorrow.`, HttpStatus.TOO_MANY_REQUESTS);
        const now = new Date();
        const row = await tx.riceScan.create({ data: {
          id, scanNumber: `TMP-${id}`, userId, clientRequestId: key, sampleType: dto.sampleType, sampleReference: dto.sampleReference, variety: dto.variety, moisturePct: dto.moisturePct,
          analyzerVersion: ANALYZER_VERSION, consentAt: now, measurement: measurement as any, results: (workOut(measurement) as any) ?? undefined, imageKey, imageExpiresAt: new Date(+now + cfg.imageRetentionDays * DAY),
        } });
        return tx.riceScan.update({ where: { id }, data: { scanNumber: formatDocumentNumber('RSC', row.scanSeq, row.createdAt) } });
      });
    } catch (e: any) {
      await this.storage.deleteObject(imageKey);
      if (e?.code === 'P2002' && key) { const first = await this.prisma.riceScan.findUnique({ where: { userId_clientRequestId: { userId, clientRequestId: key } } }); if (first) return this.get(userId, first.id); }
      throw e;
    }
    // Claude can take a minute or more, so the page does not wait for it.
    void this.analyse(scan, image).catch((e) => this.logger.error(`Scan ${scan.id} could not be saved: ${e?.message}`));
    return this.get(userId, id);
  }

  /** Runs once per scan. Only a scan that is still being processed can be completed. */
  async analyse(scan: RiceScan, image: Buffer) {
    const m = scan.measurement as unknown as Measurement, results = scan.results as unknown as Results | null;
    let data: Prisma.RiceScanUpdateManyMutationInput;
    try {
      const { answer, ...used } = await this.claude.analyse(image, SAMPLE[scan.sampleType].prompt, measurementText(m, results));
      if (answer?.is_rice === false) data = { ...used, status: 'FAILED', failureReason: 'No rice was recognised in the photo.' };
      else {
        const assessment = cleanAssessment(answer, scan.sampleType === 'PADDY'), graded = scoreOf(results, assessment);
        data = { ...used, status: 'COMPLETED', assessment: { ...assessment, scoreBasis: graded?.basis ?? null } as any, score: graded?.score ?? null, grade: graded?.grade ?? null };
      }
    } catch (e: any) {
      if (!(e instanceof AnalysisError)) this.logger.error(`Scan ${scan.id} failed: ${e?.message}`);
      data = { status: 'FAILED', failureReason: e instanceof AnalysisError ? e.message : 'The analysis was not completed. Please try again.', countsToLimit: e instanceof AnalysisError ? !e.ours : false };
    }
    if (data.status === 'FAILED') data.imageExpiresAt = new Date(); // nothing to look back at, so the photo goes now
    const saved = await this.prisma.riceScan.updateMany({ where: { id: scan.id, status: 'PROCESSING' }, data: { ...data, completedAt: new Date() } });
    if (!saved.count) return;
    const done = data.status === 'COMPLETED';
    await this.notifications.notifyMany([{ userId: scan.userId, type: NotificationType.ANALYSIS_UPDATE, title: done ? 'Rice analysis completed' : 'Rice analysis failed', body: done ? `Scan ${scan.scanNumber} is ready. It is indicative only.` : `Scan ${scan.scanNumber}: ${data.failureReason}`,
      data: destination('/rice-analyzer', { tab: 'history', entityType: 'ricescan', entityId: scan.id }) }]).catch((e) => this.logger.warn(`Notification failed: ${e?.message}`));
    if (!done) await this.removeImages();
  }

  // ─── READING ──────────────────────────────────────────────────────────────
  /** What anyone allowed to see a scan sees. The photo, sample reference and owner's id are left out. */
  private shape(s: RiceScan) {
    const { grains: _grains, ...measuring } = s.measurement as any;
    return {
      id: s.id, scanNumber: s.scanNumber, sampleType: s.sampleType, variety: s.variety, moisturePct: s.moisturePct === null ? null : Number(s.moisturePct), status: s.status, createdAt: s.createdAt, completedAt: s.completedAt,
      results: s.results, measuring: { ok: !!s.results, reason: s.results ? null : measuring.reason ?? 'The grains were not measured.' }, assessment: s.assessment, score: s.score, grade: s.grade, analyzerVersion: s.analyzerVersion, disclaimer: DISCLAIMER,
    };
  }
  private own(s: any) {
    return {
      ...this.shape(s), sampleReference: s.sampleReference, failureReason: s.failureReason, hasImage: !!s.imageKey && !s.imageDeletedAt && s.imageExpiresAt > new Date(), imageExpiresAt: s.imageExpiresAt, imageDeletedAt: s.imageDeletedAt,
      links: s.links.map((l: any) => ({ id: l.id, kind: l.productId ? 'LISTING' : 'AUCTION', targetId: l.productId ?? l.auctionId, name: l.product?.name ?? [l.auction?.auctionNumber, l.auction?.title].filter(Boolean).join(', ') })),
    };
  }
  private async mine(userId: string, id: string) {
    const s = await this.prisma.riceScan.findFirst({ where: { id, userId }, include: { links: live } });
    if (!s) throw new NotFoundException('Scan not found');
    return s;
  }
  async get(userId: string, id: string) {
    const s = await this.mine(userId, id);
    return { ...this.own(s), grains: s.results ? (s.measurement as any).grains : [] };
  }
  async list(userId: string, page = 1) {
    const take = 20;
    const [rows, total, usedToday, info] = await Promise.all([
      this.prisma.riceScan.findMany({ where: { userId }, include: { links: live }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * take, take }), this.prisma.riceScan.count({ where: { userId } }), this.usedToday(this.prisma, userId), this.config.info(),
    ]);
    return { ...info, usedToday, data: rows.map((s) => this.own(s)), meta: { page, total, totalPages: Math.max(1, Math.ceil(total / take)) } };
  }
  async imageUrl(userId: string, id: string) {
    const s = await this.mine(userId, id);
    if (!s.imageKey || s.imageDeletedAt || s.imageExpiresAt <= new Date()) throw new NotFoundException('The photo has been deleted. The results are still available.');
    return { url: await this.storage.getPresignedUrl(s.imageKey, 300) };
  }
  async deleteImage(userId: string, id: string) {
    const s = await this.mine(userId, id);
    if (s.status === 'PROCESSING') throw new BadRequestException('Wait until the analysis has finished.');
    if (s.imageKey && !s.imageDeletedAt) { await this.storage.removeObject(s.imageKey); await this.prisma.riceScan.update({ where: { id }, data: { imageKey: null, imageDeletedAt: new Date() } }); }
    return this.get(userId, id);
  }

  // ─── SHARING ON A LISTING OR AUCTION ──────────────────────────────────────
  async linkOptions(userId: string) {
    const [products, auctions] = await Promise.all([
      this.prisma.product.findMany({ where: { sellerId: userId, auctionId: null, category: { contains: 'rice', mode: 'insensitive' }, status: { notIn: ['REJECTED', 'REMOVED', 'SOLD'] } }, select: { id: true, name: true }, orderBy: { createdAt: 'desc' }, take: 100 }),
      this.prisma.auction.findMany({ where: { creatorId: userId, type: 'SELLER', category: { contains: 'rice', mode: 'insensitive' }, status: { in: ['DRAFT', 'SUBMITTED', 'REJECTED', 'SCHEDULED', 'LIVE'] } }, select: { id: true, title: true, auctionNumber: true }, orderBy: { createdAt: 'desc' }, take: 100 }),
    ]);
    return { products, auctions: auctions.map((a) => ({ id: a.id, name: [a.auctionNumber, a.title].filter(Boolean).join(', ') })) };
  }
  async link(userId: string, id: string, dto: LinkRiceScanDto) {
    if (!dto.productId === !dto.auctionId) throw new BadRequestException('Choose one listing or one auction.');
    const s = await this.mine(userId, id);
    if (s.status !== 'COMPLETED') throw new BadRequestException('Only a completed scan can be shown to buyers.');
    const options = await this.linkOptions(userId);
    if (!(dto.productId ? options.products : options.auctions).some((x) => x.id === (dto.productId ?? dto.auctionId))) throw new NotFoundException(dto.productId ? 'Rice listing not found among your listings.' : 'Auction not found among your auctions.');
    try { await this.prisma.riceScanLink.create({ data: { scanId: id, productId: dto.productId, auctionId: dto.auctionId } }); }
    catch (e: any) { if (e?.code !== 'P2002') throw e; } // already shown there
    await recordAudit(this.prisma, userId, 'rice_scan_linked', 'rice_scan', id, { productId: dto.productId, auctionId: dto.auctionId });
    return this.get(userId, id);
  }
  async unlink(userId: string, linkId: string) {
    const l = await this.prisma.riceScanLink.findFirst({ where: { id: linkId, removedAt: null, scan: { userId } } });
    if (!l) throw new NotFoundException('Link not found');
    await this.prisma.riceScanLink.update({ where: { id: linkId }, data: { removedAt: new Date() } });
    await recordAudit(this.prisma, userId, 'rice_scan_unlinked', 'rice_scan', l.scanId, { productId: l.productId, auctionId: l.auctionId });
    return this.get(userId, l.scanId);
  }
  /** Which live links this person may open: their own, or those on a published listing or auction. */
  private visible(viewerId: string): Prisma.RiceScanLinkWhereInput {
    return { removedAt: null, scan: { status: 'COMPLETED' }, OR: [{ scan: { userId: viewerId } }, { product: { status: { in: ProductsService.PUBLIC_STATUSES as any } } }, { auction: { status: { in: [...PUBLISHED] } } }] };
  }
  async shownOn(viewerId: string, target: { productId: string } | { auctionId: string }) {
    const rows = await this.prisma.riceScanLink.findMany({ where: { AND: [this.visible(viewerId), target] }, include: { scan: true }, orderBy: { createdAt: 'desc' }, take: 10 });
    return rows.map((l) => this.shape(l.scan));
  }

  // ─── REPORT ───────────────────────────────────────────────────────────────
  async report(viewerId: string, id: string) {
    const s = await this.prisma.riceScan.findFirst({ where: { id, OR: [{ userId: viewerId }, { links: { some: this.visible(viewerId) } }] } });
    if (!s) throw new NotFoundException('Scan not found');
    if (s.status !== 'COMPLETED') throw new BadRequestException('The report is available once the analysis is complete.');
    const r = s.results as unknown as Results | null, a = s.assessment as unknown as Assessment & { scoreBasis: string[] | null }, isOwner = s.userId === viewerId;
    const line = (label: string, v: any, unit = '') => (v === null || v === undefined || v === '' ? [] : [{ label: `${label}: ${v}${unit}` }]);
    const pdf = await renderPdfDocument({
      documentTitle: 'RICE IMAGE ANALYSIS', documentNumber: s.scanNumber, issuedAt: s.completedAt!, fromLabel: 'Type of document', fromLines: ['Digital image assessment', 'Indicative only', 'Not a laboratory certificate'],
      toLabel: 'Sample', toLines: [SAMPLE[s.sampleType].name, s.variety ? `Declared variety: ${s.variety}` : '', isOwner && s.sampleReference ? `Reference: ${s.sampleReference}` : ''],
      meta: [
        ['Scanned', new Date(s.createdAt).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' })], ['Measured from', r ? `${r.grainCount} separate grains; ${r.touching} touching and ${r.cut} cut off were left out` : `Not measured. ${(s.measurement as any).reason ?? ''}`],
        ['Scale', r ? `${r.pxPerMm} pixels per mm, set by the user on a ruler in the photo` : 'None'], ['Indicative score', s.score === null ? 'Not given' : `${s.score} of 100: ${s.grade}`], ...(a.scoreBasis?.length ? [['Score made up of', a.scoreBasis.join('; ')] as [string, string]] : []), ['Analyzer version', `${s.analyzerVersion}, ${s.model}`],
      ],
      lineItems: [
        ...(r ? [...line('Average length of whole grains', r.avgLengthMm, ' mm'), ...line('Average width of whole grains', r.avgWidthMm, ' mm'), ...line('Length to width ratio', r.lwRatio), ...line('Whole grains', r.wholePct, '%'), ...line('Head broken', r.headBrokenPct, '%'), ...line('Broken (B1, B2 and B3)', `${r.brokenPct}% (${r.b1Pct}%, ${r.b2Pct}%, ${r.b3Pct}%)`)] : []),
        ...line('Likely variety, by appearance', a.variety.name && `${a.variety.name}${a.variety.confidence ? ` (confidence: ${a.variety.confidence.toLowerCase()})` : ''}`), ...a.otherVarieties.flatMap((v) => line('Possible other variety', `${v.name}${v.pct === null ? '' : `, about ${v.pct}%`}`)),
        ...line('Chalky, by eye', a.chalkyPct, '%'), ...line('Damaged, by eye', a.damagedPct, '%'), ...line('Discoloured, by eye', a.discolouredPct, '%'), ...line('Yellow, by eye', a.yellowPct, '%'), ...line('Immature, by eye', a.immaturePct, '%'), ...line('Foreign matter, by eye', a.foreignMatterPct, '%'),
        ...line('Uniformity, by eye', a.uniformity, ' of 100'), ...line('Colour', a.colour), ...line('Shape', a.shape), ...line('Milling', a.millingDegree), ...line('Husk', a.paddy && [a.paddy.huskColour, a.paddy.huskCondition].filter(Boolean).join(', ')),
        ...line('Moisture, stated by the user', s.moisturePct === null ? null : Number(s.moisturePct), '%'), ...line('Observations', a.observations), ...line('Conclusion', a.conclusion),
      ],
      footerNote: `${DISCLAIMER} "By eye" figures are estimates made by artificial intelligence from the photo. Percentages are by number of grains, not weight. For a sale that needs certified quality, use an approved laboratory.`,
    });
    const key = `rice-reports/${s.id}${isOwner ? '' : '-shared'}.pdf`;
    await this.storage.putObject(key, pdf, 'application/pdf');
    return { url: await this.storage.getPresignedUrl(key, 300), fileName: `${s.scanNumber}.pdf` };
  }

  // ─── ADMINISTRATOR ────────────────────────────────────────────────────────
  async overview() {
    const month = new Date(Date.now() - 30 * DAY);
    const [byStatus, tokens, users, photos, overdue, recent] = await Promise.all([
      this.prisma.riceScan.groupBy({ by: ['status'], where: { createdAt: { gte: month } }, _count: true }), this.prisma.riceScan.aggregate({ where: { createdAt: { gte: month } }, _sum: { inputTokens: true, outputTokens: true } }),
      this.prisma.riceScan.groupBy({ by: ['userId'], where: { createdAt: { gte: month } } }), this.prisma.riceScan.count({ where: { imageKey: { not: null } } }), this.prisma.riceScan.count({ where: { imageKey: { not: null }, imageExpiresAt: { lt: new Date(Date.now() - DAY) } } }),
      this.prisma.riceScan.findMany({ orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, scanNumber: true, sampleType: true, status: true, failureReason: true, createdAt: true } }),
    ]);
    const n = (st: string) => byStatus.find((x) => x.status === st)?._count ?? 0;
    return { last30Days: { completed: n('COMPLETED'), failed: n('FAILED'), users: users.length, inputTokens: tokens._sum.inputTokens ?? 0, outputTokens: tokens._sum.outputTokens ?? 0 }, photosStored: photos, photosOverdue: overdue, recent };
  }

  // ─── HOUSEKEEPING ─────────────────────────────────────────────────────────
  @Cron(CronExpression.EVERY_10_MINUTES)
  async tidy() {
    if (this.idle.paused) return;
    try {
      // A restart in the middle of an analysis leaves it unfinished; close it so the user can try again.
      const stuck = await this.prisma.riceScan.updateMany({ where: { status: 'PROCESSING', createdAt: { lt: new Date(Date.now() - STUCK_MINUTES * 60_000) } }, data: { status: 'FAILED', failureReason: 'The analysis was interrupted. Please try again.', countsToLimit: false, imageExpiresAt: new Date(), completedAt: new Date() } });
      if (stuck.count) this.logger.warn(`${stuck.count} interrupted scans closed`);
      await this.removeImages();
      // While the analyzer is off, an hourly look is enough to delete photos on time.
      await this.idle.check(async () => !(await this.config.info()).enabled && !(await this.prisma.riceScan.findFirst({
        where: { OR: [{ status: 'PROCESSING' }, { imageKey: { not: null }, imageExpiresAt: { lte: new Date() } }] }, select: { id: true } })));
    } catch (e: any) { this.logger.error(`Rice scan housekeeping failed: ${e?.message}`); }
  }
  /** Deletes photos whose time is up. A photo is recorded as deleted only after the storage confirmed it. */
  async removeImages() {
    const due = await this.prisma.riceScan.findMany({ where: { imageKey: { not: null }, imageExpiresAt: { lte: new Date() }, status: { not: 'PROCESSING' } }, select: { id: true, imageKey: true }, orderBy: { imageExpiresAt: 'asc' }, take: 200 });
    let removed = 0;
    for (const s of due) {
      try { await this.storage.removeObject(s.imageKey!); await this.prisma.riceScan.update({ where: { id: s.id }, data: { imageKey: null, imageDeletedAt: new Date() } }); removed++; }
      catch (e: any) { this.logger.error(`Photo of scan ${s.id} could not be deleted; it will be tried again: ${e?.message}`); }
    }
    return removed;
  }
}
