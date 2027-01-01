// Quality after delivery: the buyer may have an approved laboratory test the delivered goods, and the result is compared with
// the original certificate using the limits published before the auction.
//
//   INSPECTION -> WITHIN_TOLERANCE (finished)
//             \-> DISCREPANCY -> [VERIFICATION by another laboratory] -> UNDER_REVIEW -> RESOLVED (accept | adjust | void)
//
// While a case is open the order cannot be completed. A complaint alone never cancels an award: that needs a laboratory finding
// beyond the limits and an administrator's decision.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { NotificationType, Prisma, QualityCase } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../common/storage/storage.service';
import { destination } from '../notifications/destinations';
import { recordAudit } from '../common/utils/audit.util';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { documentData, StoredFile } from '../common/utils/files.util';
import { LotCertificatesService } from './lot-certificates.service';
import { AuctionDepositsService } from './auction-deposits.service';
import { Actor, AuctionsService } from './auctions.service';
import { AdjustmentDto, DecideCaseDto, OpenCaseDto } from './auctions.dto';
import { compareQuality, ResultRow, Tolerance } from './auction-rules.util';
import { OPEN_CASE_STATUSES, voidAward } from './auction-order.util';

const DAY = 86_400_000;
const DEAD_REQUEST = ['CANCELLED', 'LAB_REJECTED', 'SELLER_REJECTED'];
const include = { award: { include: { auction: true, order: { select: { id: true, orderNumber: true, status: true } } } }, evidence: { orderBy: { createdAt: 'asc' as const } }, events: { orderBy: { createdAt: 'asc' as const } } };
type Full = Prisma.QualityCaseGetPayload<{ include: typeof include }>;

@Injectable()
export class QualityCasesService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService, private storage: StorageService, private auctions: AuctionsService, private certificates: LotCertificatesService, private deposits: AuctionDepositsService) {}

  private log(tx: Prisma.TransactionClient, caseId: string, type: string, actorId: string | null, note?: string | null) { return tx.qualityCaseEvent.create({ data: { caseId, type, actorId, note } }); }
  private toParty(c: Full, side: 'BUYER' | 'SELLER', title: string, body: string) {
    return { userId: side === 'BUYER' ? c.award.buyerId : c.award.sellerId, type: NotificationType.AUCTION_UPDATE, title, body: `${c.caseNumber}: ${body}`, data: destination(side === 'BUYER' ? '/buyer' : '/seller', { tab: 'auctions', entityType: 'qualitycase', entityId: c.id }) };
  }
  private async toAdmins(c: Full, title: string, body: string) {
    const admins = await this.prisma.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } });
    await this.notifications.notifyMany(admins.map((a) => ({ userId: a.id, type: NotificationType.AUCTION_UPDATE, title, body: `${c.caseNumber}: ${body}`, data: destination('/admin', { tab: 'auctions', entityType: 'qualitycase', entityId: c.id }) })));
  }
  private async load(id: string) {
    const c = await this.prisma.qualityCase.findUnique({ where: { id }, include });
    if (!c) throw new NotFoundException('Quality case not found');
    return c;
  }
  private async forParty(user: Actor, id: string) {
    const c = await this.load(id);
    const side = c.award.buyerId === user.id ? 'BUYER' as const : c.award.sellerId === user.id ? 'SELLER' as const : null;
    if (!side && user.role !== 'ADMIN') throw new NotFoundException('Quality case not found');
    return { c, side };
  }

  // ─── LABORATORY TESTS ─────────────────────────────────────────────────────
  private metricIds(tolerances: unknown) { return (tolerances as Tolerance[]).map((t) => t.metricId); }

  /** Laboratories able to test everything the limits mention, leaving out those already involved. */
  async labs(user: Actor, awardId: string) {
    const w = await this.prisma.auctionAward.findUnique({ where: { id: awardId }, include: { auction: true } });
    if (!w || (w.buyerId !== user.id && w.sellerId !== user.id && user.role !== 'ADMIN')) throw new NotFoundException('Award not found');
    return this.certificates.labsFor(w.auction.cropId, await this.involvedLabs(awardId), this.metricIds(w.auction.tolerances));
  }
  /** The certifying laboratory does not check its own work, and a second opinion comes from a third laboratory. */
  private async involvedLabs(awardId: string) {
    const w = await this.prisma.auctionAward.findUniqueOrThrow({ where: { id: awardId } });
    const cert = await this.prisma.lotCertificate.findUniqueOrThrow({ where: { id: w.certificateId }, select: { labId: true } });
    const open = await this.prisma.qualityCase.findFirst({ where: { awardId, status: { in: ['DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW'] } } });
    const tested = open ? await this.prisma.testingRequest.findUnique({ where: { id: open.inspectionRequestId }, select: { agencyId: true } }) : null;
    return [cert.labId, ...(tested ? [tested.agencyId] : [])];
  }
  private async order(tx: Prisma.TransactionClient, p: { requesterId: string; award: { orderId: string | null; certificateId: string; awardNumber: string | null; quantityTons: Prisma.Decimal }; auction: { cropId: string; tolerances: unknown }; dto: OpenCaseDto; labs: any[]; title: string }) {
    const when = new Date(p.dto.preferredDate);
    if (when.getTime() < Date.now() - DAY) throw new BadRequestException('Choose a sample collection date from today.');
    const lab = p.labs.find((l) => l.agencyId === p.dto.agencyId);
    if (!lab) throw new BadRequestException('That laboratory cannot do this inspection. Choose another one.');
    const cert = await tx.lotCertificate.findUniqueOrThrow({ where: { id: p.award.certificateId } });
    const metrics = this.metricIds(p.auction.tolerances).map((id) => lab.metrics.find((m: any) => m.id === id));
    return this.certificates.createTest({
      requesterId: p.requesterId, agencyId: p.dto.agencyId, metrics, cropId: p.auction.cropId, stageName: cert.stageName, orderId: p.award.orderId!, when, location: p.dto.sampleLocation.trim(), notes: p.dto.note,
      snapshot: { name: cert.variety, variety: cert.variety, unit: 'Ton', listedQuantity: Number(p.award.quantityTons), listingRef: p.award.awardNumber, purpose: 'DELIVERY_INSPECTION' },
      title: p.title, body: `Please quote for an independent inspection of delivered goods (${p.award.awardNumber}). Your laboratory must take the sample itself.`,
    }, tx);
  }

  // ─── BUYER ────────────────────────────────────────────────────────────────
  async open(user: Actor, awardId: string, dto: OpenCaseDto) {
    const w = await this.prisma.auctionAward.findUnique({ where: { id: awardId }, include: { auction: true } });
    if (!w || w.buyerId !== user.id) throw new NotFoundException('Award not found');
    const labs = await this.labs(user, awardId);
    const id = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "auction_awards" WHERE "id" = ${awardId} FOR UPDATE`; // completing the order takes the same lock
      const [award, order] = await Promise.all([tx.auctionAward.findUniqueOrThrow({ where: { id: awardId } }), tx.order.findUniqueOrThrow({ where: { id: w.orderId! } })]);
      if (award.status !== 'CONFIRMED' || order.status !== 'DELIVERED') throw new BadRequestException('An inspection can be ordered after you confirm delivery and before you complete the order.');
      const before = await tx.qualityCase.findMany({ where: { awardId } });
      if (before.some((c) => OPEN_CASE_STATUSES.includes(c.status))) throw new ConflictException('An inspection is already open for this delivery.');
      if (before.some((c) => c.status !== 'CANCELLED')) throw new BadRequestException('This delivery was already inspected.');
      const delivered = await tx.orderStatusHistory.findFirst({ where: { orderId: order.id, status: 'DELIVERED' }, orderBy: { createdAt: 'desc' } });
      if (!delivered || delivered.createdAt.getTime() + w.auction.inspectionDays * DAY < Date.now()) throw new BadRequestException(`The ${w.auction.inspectionDays} days to order an inspection have passed.`);
      const request = await this.order(tx, { requesterId: user.id, award: w, auction: w.auction, dto, labs, title: 'Delivery inspection requested' });
      const c = await tx.qualityCase.create({ data: { awardId, openedById: user.id, note: dto.note?.trim() || null, inspectionRequestId: request.id } });
      await tx.qualityCase.update({ where: { id: c.id }, data: { caseNumber: formatDocumentNumber('QCS', c.caseSeq, c.createdAt) } });
      await this.log(tx, c.id, 'OPENED', user.id, dto.note?.trim());
      return c.id;
    });
    const c = await this.load(id);
    await this.notifications.notify(this.toParty(c, 'SELLER', 'The buyer ordered an inspection', `an independent laboratory will test the goods from ${c.award.awardNumber}.`));
    return this.get(user, id);
  }

  /** The laboratory declined or the wrong one was chosen: move the inspection (or the verification) to another one. */
  async changeLab(user: Actor, id: string, dto: OpenCaseDto) {
    const { c } = await this.forParty(user, id);
    const verifying = c.status === 'VERIFICATION';
    if (!verifying && c.status !== 'INSPECTION') throw new BadRequestException('There is no inspection waiting for a laboratory.');
    const current = await this.prisma.testingRequest.findUniqueOrThrow({ where: { id: verifying ? c.verificationRequestId! : c.inspectionRequestId } });
    if (current.requesterId !== user.id) throw new ForbiddenException('Only the person who ordered this test can change the laboratory.');
    if (!DEAD_REQUEST.includes(current.status) && !['REQUESTED', 'QUOTE_REJECTED', 'QUOTE_EXPIRED'].includes(current.status)) throw new BadRequestException('This laboratory is already working on it. Decline its quotation or cancel the request first.');
    const labs = await this.labs(user, c.awardId);
    await this.prisma.$transaction(async (tx) => {
      const next = await this.order(tx, { requesterId: user.id, award: c.award, auction: c.award.auction, dto, labs, title: 'Delivery inspection requested' });
      await tx.testingRequest.updateMany({ where: { id: current.id, status: { in: ['REQUESTED', 'QUOTE_REJECTED', 'QUOTE_EXPIRED'] } }, data: { status: 'CANCELLED' } });
      const r = await tx.qualityCase.updateMany({ where: { id, status: c.status, ...(verifying ? { verificationRequestId: current.id } : { inspectionRequestId: current.id }) }, data: verifying ? { verificationRequestId: next.id } : { inspectionRequestId: next.id } });
      if (!r.count) throw new ConflictException('This case just changed. Refresh and try again.');
      await this.log(tx, id, 'LAB_CHANGED', user.id);
    });
    return this.get(user, id);
  }

  async withdraw(user: Actor, id: string) {
    const { c, side } = await this.forParty(user, id);
    if (side !== 'BUYER') throw new ForbiddenException('Only the buyer can withdraw this case.');
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.qualityCase.updateMany({ where: { id, status: { in: ['INSPECTION', 'DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW'] } }, data: { status: 'CANCELLED' } });
      if (!r.count) throw new BadRequestException('This case is already finished.');
      await tx.testingRequest.updateMany({ where: { id: { in: [c.inspectionRequestId, c.verificationRequestId].filter(Boolean) as string[] }, status: { in: ['REQUESTED', 'QUOTED', 'QUOTE_REJECTED', 'QUOTE_EXPIRED'] } }, data: { status: 'CANCELLED' } });
      await this.log(tx, id, 'WITHDRAWN', user.id);
    });
    await this.notifications.notify(this.toParty(c, 'SELLER', 'Quality case withdrawn', 'the buyer withdrew it. The order can be completed.'));
    return this.get(user, id);
  }

  // ─── COMPARISON ───────────────────────────────────────────────────────────
  /** Picks up submitted (or corrected) laboratory reports. Runs every minute and whenever a case is opened on screen. */
  async evaluate(id: string): Promise<boolean> {
    const c = await this.load(id);
    if (!OPEN_CASE_STATUSES.includes(c.status)) return false;
    const cert = await this.prisma.lotCertificate.findUniqueOrThrow({ where: { id: c.award.certificateId } });
    const read = async (requestId: string | null, previous: any) => {
      if (!requestId) return null;
      const report = await this.prisma.testingReport.findFirst({ where: { requestId }, orderBy: { version: 'desc' } });
      if (!report || !Array.isArray(report.results) || previous?.reportVersion === report.version) return null;
      const out = compareQuality(cert.results as unknown as ResultRow[], report.results as unknown as ResultRow[], c.award.auction.tolerances as unknown as Tolerance[]);
      return { ...out, reportVersion: report.version, labName: report.labName, at: report.submittedAt };
    };
    const [first, second] = [await read(c.inspectionRequestId, c.comparison), await read(c.verificationRequestId, c.verificationComparison)];
    if (!first && !second) return false;
    const days = (c.award.auction.rules as any)?.caseResponseDays ?? 3;
    let status = c.status;
    if (first && c.status === 'INSPECTION') status = first.beyond ? 'DISCREPANCY' : 'WITHIN_TOLERANCE';
    if (second && c.status === 'VERIFICATION') status = 'UNDER_REVIEW';
    const saved = await this.prisma.$transaction(async (tx) => {
      const r = await tx.qualityCase.updateMany({
        where: { id, status: c.status, updatedAt: c.updatedAt },
        data: { status, ...(first && { comparison: first as any, beyondTolerance: first.beyond }), ...(second && { verificationComparison: second as any, verificationBeyond: second.beyond }), ...(status === 'DISCREPANCY' && c.status === 'INSPECTION' && { respondBy: new Date(Date.now() + days * DAY) }) },
      });
      if (r.count) await this.log(tx, id, second ? 'VERIFICATION_RESULT' : 'INSPECTION_RESULT', null, `${(second ?? first)!.labName}: ${(second ?? first)!.beyond ? 'beyond the agreed limits' : 'within the agreed limits'}`);
      return r.count > 0;
    });
    if (!saved) return false;
    if (status === 'WITHIN_TOLERANCE') await this.notifications.notifyMany((['BUYER', 'SELLER'] as const).map((s) => this.toParty(c, s, 'Inspection passed', 'the delivered goods are within the agreed limits. The order can be completed.')));
    else if (status === 'DISCREPANCY') {
      await this.notifications.notifyMany([this.toParty(c, 'SELLER', 'Quality dispute raised', `the inspection found differences beyond the agreed limits. Respond within ${days} days.`), this.toParty(c, 'BUYER', 'Inspection found differences', 'the results are beyond the agreed limits. The seller has been asked to respond.')]);
      await this.toAdmins(c, 'Quality dispute raised', `${c.award.awardNumber} is beyond the agreed limits.`);
    } else await this.toAdmins(c, 'Quality case to decide', 'new laboratory results are ready.');
    return true;
  }

  // ─── BOTH PARTIES ─────────────────────────────────────────────────────────
  async respond(user: Actor, id: string, note: string) {
    const { c, side } = await this.forParty(user, id);
    if (side !== 'SELLER') throw new ForbiddenException('Only the seller can answer the finding.');
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.qualityCase.updateMany({ where: { id, status: { in: ['DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW'] }, sellerRespondedAt: null }, data: { sellerResponse: note.trim(), sellerRespondedAt: new Date() } });
      if (!r.count) throw new BadRequestException('There is nothing to answer on this case.');
      await tx.qualityCase.updateMany({ where: { id, status: 'DISCREPANCY' }, data: { status: 'UNDER_REVIEW' } });
      await this.log(tx, id, 'SELLER_RESPONDED', user.id, note.trim());
    });
    await this.notifications.notify(this.toParty(c, 'BUYER', 'The seller responded', note.trim().slice(0, 200)));
    await this.toAdmins(c, 'Quality case to decide', 'the seller responded.');
    return this.get(user, id);
  }

  /** A second, different laboratory. Whoever asks for it orders and pays for it. Once per case. */
  async verify(user: Actor, id: string, dto: OpenCaseDto) {
    const { c, side } = await this.forParty(user, id);
    if (!side) throw new ForbiddenException('Only the buyer or the seller can ask for a second test.');
    if (!['DISCREPANCY', 'UNDER_REVIEW'].includes(c.status) || c.verificationRequestId) throw new BadRequestException('A second test cannot be ordered now.');
    const labs = await this.labs(user, c.awardId);
    await this.prisma.$transaction(async (tx) => {
      const request = await this.order(tx, { requesterId: user.id, award: c.award, auction: c.award.auction, dto, labs, title: 'Second inspection requested' });
      const r = await tx.qualityCase.updateMany({ where: { id, status: c.status, verificationRequestId: null }, data: { status: 'VERIFICATION', verificationRequestId: request.id } });
      if (!r.count) throw new ConflictException('This case just changed. Refresh and try again.');
      await this.log(tx, id, 'VERIFICATION_ORDERED', user.id, dto.note?.trim());
    });
    await this.notifications.notify(this.toParty(c, side === 'BUYER' ? 'SELLER' : 'BUYER', 'A second test was ordered', 'another laboratory will check the goods.'));
    return this.get(user, id);
  }

  async addEvidence(user: Actor, id: string, label: string, file: StoredFile | undefined) {
    const doc = documentData(file);
    const { c } = await this.forParty(user, id);
    if (!OPEN_CASE_STATUSES.includes(c.status)) throw new BadRequestException('This case is closed.');
    if (c.evidence.length >= 30) throw new BadRequestException('This case already has 30 files.');
    await this.prisma.$transaction(async (tx) => {
      await tx.qualityCaseEvidence.create({ data: { caseId: id, uploadedById: user.id, label: label.trim(), s3Key: doc.s3Key, fileName: doc.fileName } });
      await this.log(tx, id, 'EVIDENCE_ADDED', user.id, label.trim());
    });
    return this.get(user, id);
  }
  async evidenceUrl(user: Actor, id: string, evidenceId: string) {
    const { c } = await this.forParty(user, id);
    const e = c.evidence.find((x) => x.id === evidenceId);
    if (!e) throw new NotFoundException('File not found');
    return { url: await this.storage.getPresignedUrl(e.s3Key, 300), fileName: e.fileName };
  }

  /** A price reduction needs both sides: one proposes an amount, the other sends the same amount to agree. */
  async adjustment(user: Actor, id: string, dto: AdjustmentDto) {
    const { c, side } = await this.forParty(user, id);
    if (!side) throw new ForbiddenException('Only the buyer and the seller can agree a reduction.');
    if (!['DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW'].includes(c.status)) throw new BadRequestException('A reduction can be agreed only after a finding beyond the limits.');
    if (dto.amount >= Number(c.award.amount)) throw new BadRequestException('The reduction must be less than the award value.');
    const own = side === 'BUYER' ? 'buyerAgreedAt' : 'sellerAgreedAt', other = side === 'BUYER' ? 'sellerAgreedAt' : 'buyerAgreedAt';
    const same = c.adjustmentAmount != null && Number(c.adjustmentAmount) === dto.amount;
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.qualityCase.updateMany({ where: { id, status: c.status, adjustmentAmount: c.adjustmentAmount }, data: { adjustmentAmount: dto.amount, [own]: new Date(), ...(!same && { [other]: null }) } });
      if (!r.count) throw new ConflictException('The proposal just changed. Refresh and check the amount.');
      await this.log(tx, id, same && c[other] ? 'REDUCTION_AGREED' : 'REDUCTION_PROPOSED', user.id, `PKR ${dto.amount.toLocaleString('en-US')}`);
    });
    await this.notifications.notify(this.toParty(c, side === 'BUYER' ? 'SELLER' : 'BUYER', same && c[other] ? 'Price reduction agreed' : 'Price reduction proposed', `PKR ${dto.amount.toLocaleString('en-US')}`));
    if (same && c[other]) await this.toAdmins(c, 'Price reduction to confirm', 'both parties agreed an amount.');
    return this.get(user, id);
  }

  // ─── ADMINISTRATOR ────────────────────────────────────────────────────────
  async decide(admin: Actor, id: string, dto: DecideCaseDto) {
    await this.evaluate(id);
    const c = await this.load(id);
    const answered = !!c.sellerRespondedAt || (!!c.respondBy && c.respondBy <= new Date());
    if (!['DISCREPANCY', 'UNDER_REVIEW'].includes(c.status)) throw new BadRequestException(c.status === 'INSPECTION' || c.status === 'VERIFICATION' ? 'Wait for the laboratory results before deciding.' : 'This case is already finished.');
    if (dto.decision === 'VOID') {
      if (!answered) throw new BadRequestException('The seller still has time to answer.');
      if (!(c.verificationBeyond ?? c.beyondTolerance)) throw new BadRequestException('The latest laboratory result is within the agreed limits, so the award cannot be cancelled for quality.');
    }
    if (dto.decision === 'ADJUST' && !(c.buyerAgreedAt && c.sellerAgreedAt && c.adjustmentAmount)) throw new BadRequestException('Both parties must agree the amount before you can confirm a reduction.');
    const note = dto.note.trim();
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.qualityCase.updateMany({ where: { id, status: c.status, updatedAt: c.updatedAt }, data: { status: 'RESOLVED', decision: dto.decision, decisionNote: note, decidedAt: new Date(), decidedById: admin.id, ...(dto.decision !== 'ADJUST' && { adjustmentAmount: null }) } });
      if (!r.count) throw new ConflictException('This case just changed. Refresh and review it again.');
      await this.log(tx, id, `DECIDED_${dto.decision}`, admin.id, note);
      if (dto.decision === 'VOID') await voidAward(tx, c.awardId, { actorId: admin.id, reason: `Quality beyond the agreed limits (${c.caseNumber})`, faultParty: 'SELLER', forfeitDeposit: dto.forfeitDeposit });
    });
    await recordAudit(this.prisma, admin.id, 'quality_case_decided', 'quality_case', id, { decision: dto.decision, note });
    const text = dto.decision === 'ACCEPT' ? 'the goods are accepted as delivered. The order can be completed.' : dto.decision === 'ADJUST' ? `the price reduction of PKR ${Number(c.adjustmentAmount).toLocaleString('en-US')} is confirmed. Settle it directly, then complete the order.` : 'the award was cancelled.';
    await this.notifications.notifyMany((['BUYER', 'SELLER'] as const).map((s) => this.toParty(c, s, 'Quality case decided', text)));
    await this.deposits.settle(c.award.auctionId);
    return this.get(admin, id);
  }

  async adminList() {
    const rows = await this.prisma.qualityCase.findMany({ orderBy: { updatedAt: 'desc' }, take: 200, include: { award: { select: { awardNumber: true, amount: true, auction: { select: { title: true } } } } } });
    return rows.map((c) => ({ id: c.id, caseNumber: c.caseNumber, status: c.status, decision: c.decision, awardNumber: c.award.awardNumber, title: c.award.auction.title, amount: Number(c.award.amount), beyond: c.verificationBeyond ?? c.beyondTolerance, respondBy: c.respondBy, createdAt: c.createdAt }));
  }

  // ─── VIEW ─────────────────────────────────────────────────────────────────
  async get(user: Actor, id: string) {
    await this.forParty(user, id); // access first, so a stranger cannot trigger any work
    await this.evaluate(id);
    const { c, side } = await this.forParty(user, id);
    const [cert, people, tests] = await Promise.all([
      this.prisma.lotCertificate.findUniqueOrThrow({ where: { id: c.award.certificateId } }), this.prisma.user.findMany({ where: { id: { in: [c.award.sellerId, c.award.buyerId] } }, select: { id: true, profile: { select: { fullName: true } } } }),
      this.prisma.testingRequest.findMany({ where: { id: { in: [c.inspectionRequestId, c.verificationRequestId].filter(Boolean) as string[] } }, include: { agency: { select: { name: true } } } }),
    ]);
    const name = (uid: string | null) => (uid === c.award.sellerId ? 'Seller' : uid === c.award.buyerId ? 'Buyer' : uid ? 'AgriConnect' : 'System');
    // Laboratory prices stay with whoever ordered the test, so only the status and the laboratory's name are shared.
    const test = (rid: string | null) => { const t = tests.find((x) => x.id === rid); return t ? { id: t.requesterId === user.id || user.role === 'ADMIN' ? t.id : null, requestNumber: t.requestNumber, status: t.requesterId === user.id || user.role === 'ADMIN' ? t.status : ['COMPLETED', 'CANCELLED'].includes(t.status) ? t.status : 'IN_PROGRESS', lab: t.agency.name, mine: t.requesterId === user.id } : null; };
    return {
      id: c.id, caseNumber: c.caseNumber, status: c.status, side: side ?? 'ADMIN', note: c.note, createdAt: c.createdAt, respondBy: c.respondBy, award: { id: c.awardId, awardNumber: c.award.awardNumber, amount: Number(c.award.amount), quantity: Number(c.award.quantity), unit: c.award.auction.unit, title: c.award.auction.title, auctionId: c.award.auctionId, order: c.award.order },
      seller: people.find((p) => p.id === c.award.sellerId)?.profile?.fullName ?? 'Seller', buyer: people.find((p) => p.id === c.award.buyerId)?.profile?.fullName ?? 'Buyer', certificate: { id: cert.id, certificateNumber: cert.certificateNumber, labName: cert.labName }, tolerances: c.award.auction.tolerances as unknown as Tolerance[],
      inspection: test(c.inspectionRequestId), comparison: c.comparison as any, beyondTolerance: c.beyondTolerance, verification: test(c.verificationRequestId), verificationComparison: c.verificationComparison as any, verificationBeyond: c.verificationBeyond, sellerResponse: c.sellerResponse, sellerRespondedAt: c.sellerRespondedAt,
      adjustment: c.adjustmentAmount ? { amount: Number(c.adjustmentAmount), buyerAgreed: !!c.buyerAgreedAt, sellerAgreed: !!c.sellerAgreedAt } : null, decision: c.decision, decisionNote: c.decisionNote, decidedAt: c.decidedAt,
      evidence: c.evidence.map((e) => ({ id: e.id, label: e.label, fileName: e.fileName, by: name(e.uploadedById), at: e.createdAt })), events: c.events.map((e) => ({ type: e.type, note: e.note, by: name(e.actorId), at: e.createdAt })),
    };
  }

  /** Every minute: new laboratory results, and sellers who did not answer in time. */
  async sweep() {
    const open = await this.prisma.qualityCase.findMany({ where: { status: { in: ['INSPECTION', 'DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW'] } }, select: { id: true }, take: 500 });
    for (const { id } of open) await this.evaluate(id);
    const late: QualityCase[] = await this.prisma.qualityCase.findMany({ where: { status: 'DISCREPANCY', respondBy: { lte: new Date() } }, take: 200 });
    for (const row of late) {
      const r = await this.prisma.qualityCase.updateMany({ where: { id: row.id, status: 'DISCREPANCY' }, data: { status: 'UNDER_REVIEW' } });
      if (r.count) await this.toAdmins(await this.load(row.id), 'Quality case to decide', 'the seller did not respond in time.');
    }
  }
}
