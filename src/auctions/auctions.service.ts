// Creating, approving and viewing auctions. Bidding is in auction-bidding.service.ts, closing in auction-closing.service.ts.
//
//   DRAFT -> SUBMITTED -> SCHEDULED -> LIVE -> AWARDED | PARTIALLY_AWARDED | UNSUCCESSFUL
//               \-> REJECTED (edit and submit again)   \-> CLOSED (procurement: the buyer chooses) -> the same three results
//   CANCELLED from any state before the result.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Auction, NotificationType, Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService, NotifyInput } from '../notifications/notifications.service';
import { StockService, tons } from '../stock/stock.service';
import { UnitIndex } from '../catalog/unit-index';
import { destination } from '../notifications/destinations';
import { recordAudit } from '../common/utils/audit.util';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { normalizePaymentTerms, describeTerms } from '../offers/terms/payment-terms';
import { AuctionConfigService } from './auction-config.service';
import { LotCertificatesService } from './lot-certificates.service';
import { AuctionLiveService } from './auction-live.service';
import { AuctionQueryDto, ReviewAuctionDto, SaveAuctionDto } from './auctions.dto';
import { allocate, nextPrice, rank, Requirement, StandingBid, Tolerance } from './auction-rules.util';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;
export type Actor = { id: string; role: string };
export const SELLER_ROLES = ['FARMER', 'TRADER', 'MILLER', 'EXPORTER'];
export const BUYER_ROLES = [...SELLER_ROLES, 'BUYER', 'INVESTOR'];
export const PUBLISHED = ['SCHEDULED', 'LIVE', 'CLOSED', 'AWARDED', 'PARTIALLY_AWARDED', 'UNSUCCESSFUL', 'CANCELLED'] as const;
const FINISHED = ['CLOSED', 'AWARDED', 'PARTIALLY_AWARDED', 'UNSUCCESSFUL', 'CANCELLED'] as const;
const EDITABLE = ['DRAFT', 'REJECTED'];
const MIN = 60_000, DAY = 86_400_000;
const num = (d: Prisma.Decimal | null | undefined) => (d == null ? null : Number(d));

@Injectable()
export class AuctionsService {
  constructor(
    private prisma: PrismaService, private notifications: NotificationsService, private stock: StockService, private config: AuctionConfigService,
    private certificates: LotCertificatesService, private live: AuctionLiveService,
  ) {}

  // ─── SHARED WITH THE OTHER AUCTION SERVICES ───────────────────────────────
  /** Locks the auction, then reads the database clock: every time decision uses the moment after the lock was won. */
  async lock(tx: Tx, id: string): Promise<{ auction: Auction; now: Date }> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "auctions" WHERE "id" = ${id} FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Auction not found');
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    return { auction: await tx.auction.findUniqueOrThrow({ where: { id } }), now: new Date(now) };
  }

  /** Each participant's latest bid that still counts. Voided bids and barred participants are left out. */
  async standing(db: Db, auctionId: string): Promise<(StandingBid & { number: number; userId: string; quantityTons: Prisma.Decimal; receiptId: string | null; certificateId: string | null; note: string | null; createdAt: Date })[]> {
    return db.$queryRaw`
      SELECT DISTINCT ON (b."participantId") b."id", b."participantId", b."seq", b."price", b."quantity", b."quantityTons", b."acceptsPartial", b."receiptId", b."certificateId", b."note", b."createdAt", p."number", p."userId"
      FROM "auction_bids" b JOIN "auction_participants" p ON p."id" = b."participantId"
      WHERE b."auctionId" = ${auctionId} AND b."voidedAt" IS NULL AND p."blockedAt" IS NULL
      ORDER BY b."participantId", b."seq" DESC`;
  }

  event(tx: Tx, auctionId: string, type: string, actorId: string | null, opts: { isPublic?: boolean; note?: string; data?: any } = {}) {
    return tx.auctionEvent.create({ data: { auctionId, type, actorId, isPublic: !!opts.isPublic, note: opts.note, data: opts.data } });
  }

  notice(userId: string, a: { id: string }, title: string, body: string): NotifyInput {
    return { userId, type: NotificationType.AUCTION_UPDATE, title, body, data: destination(`/auctions/${a.id}`, {}) };
  }
  async toAdmins(a: { id: string }, title: string, body: string) {
    const admins = await this.prisma.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } });
    await this.notifications.notifyMany(admins.map((u) => ({ userId: u.id, type: NotificationType.AUCTION_UPDATE, title, body, data: destination('/admin', { tab: 'auctions', entityType: 'auction', entityId: a.id }) })));
  }
  async toParticipants(a: { id: string }, title: string, body: string, except: string[] = []) {
    const rows = await this.prisma.auctionParticipant.findMany({ where: { auctionId: a.id, userId: { notIn: except } }, select: { userId: true } });
    await this.notifications.notifyMany(rows.map((r) => this.notice(r.userId, a, title, body)));
  }
  /** Sends at most one of these messages, however many servers or repeats there are. */
  async once(key: string, make: () => Promise<NotifyInput[]>) {
    const claimed = await this.prisma.reminderLog.createMany({ data: [{ key }], skipDuplicates: true });
    if (claimed.count) await this.notifications.notifyMany(await make());
    return claimed.count > 0;
  }

  async requireNotSuspended(userId: string) {
    const s = await this.prisma.auctionSuspension.findUnique({ where: { userId } });
    if (s) throw new ForbiddenException(`You cannot take part in auctions: ${s.reason}`);
  }

  // ─── CREATE AND EDIT ──────────────────────────────────────────────────────
  private assertMayCreate(user: Actor, type: string) {
    const allowed = type === 'SELLER' ? SELLER_ROLES : BUYER_ROLES;
    if (!allowed.includes(user.role)) throw new ForbiddenException(type === 'SELLER' ? 'Only farmers, traders, millers and exporters can auction goods.' : 'Your account type cannot run a procurement auction.');
  }

  private async build(db: Db, user: Actor, dto: SaveAuctionDto): Promise<any> {
    const cfg = await this.config.get();
    const crop = await db.crop.findUnique({ where: { id: dto.cropId } });
    if (!crop?.isActive) throw new BadRequestException('Choose a crop from the list.');
    const required = await this.certificates.requiredMetrics(db, crop.id);
    if (!required.length) throw new BadRequestException(`AgriConnect has not opened auctions for ${crop.name} yet.`);
    const category = crop.categorySlug ?? crop.slug;
    const inTons = (await UnitIndex.load(db)).toTons(dto.quantity, dto.unit, category);
    if (inTons == null || tons(inTons).lte(0)) throw new BadRequestException(`"${dto.unit}" cannot be converted to tons. Choose a weight unit.`);

    const startsAt = new Date(dto.startsAt), closesAt = new Date(dto.closesAt), deliveryBy = new Date(dto.deliveryBy);
    const length = closesAt.getTime() - startsAt.getTime();
    if (length < cfg.minDurationMinutes * MIN) throw new BadRequestException(`An auction must run for at least ${cfg.minDurationMinutes} minutes.`);
    if (length > cfg.maxDurationDays * DAY) throw new BadRequestException(`An auction can run for up to ${cfg.maxDurationDays} days.`);
    if (deliveryBy <= closesAt) throw new BadRequestException('The delivery date must be after the auction closes.');

    const selling = dto.type === 'SELLER';
    if (selling && dto.reservePrice != null && dto.reservePrice < dto.openingPrice) throw new BadRequestException('The reserve price cannot be below the opening price.');
    if (dto.limitPrice != null) {
      if (selling && dto.limitPrice < Math.max(dto.openingPrice, dto.reservePrice ?? 0)) throw new BadRequestException('The highest price accepted cannot be below the opening or reserve price.');
      if (!selling && dto.limitPrice > dto.openingPrice) throw new BadRequestException('The lowest price accepted cannot be above your maximum price.');
    }
    if (dto.allowPartial && dto.minBidQuantity != null && dto.minBidQuantity > dto.quantity) throw new BadRequestException('The smallest bid quantity cannot be more than the total quantity.');

    // Every required measurement needs a published limit, so nobody argues later about what "materially different" means.
    const metrics = await db.cropMetric.findMany({ where: { cropId: crop.id, metric: { status: 'APPROVED', isActive: true } }, include: { metric: true } });
    const metric = (id: string) => { const m = metrics.find((x) => x.metricId === id)?.metric; if (!m) throw new BadRequestException('A quality measurement does not belong to this crop.'); return m; };
    if (new Set(dto.tolerances.map((t) => t.metricId)).size !== dto.tolerances.length) throw new BadRequestException('Each quality limit can be given only once.');
    const tolerances: Tolerance[] = dto.tolerances.map((t) => {
      const m = metric(t.metricId);
      const measured = m.valueType === 'QUANTITATIVE';
      if (measured === (t.direction === 'SAME')) throw new BadRequestException(measured ? `Give a number as the limit for ${m.name}.` : `${m.name} is not a number, so it can only be compared as "must match".`);
      return { metricId: m.id, name: m.name, unit: m.unit, valueType: m.valueType, direction: t.direction, limit: measured ? t.limit ?? 0 : null };
    });
    const uncovered = required.filter((m) => !tolerances.some((t) => t.metricId === m.id));
    if (uncovered.length) throw new BadRequestException(`Give an acceptable difference for: ${uncovered.map((m) => m.name).join(', ')}.`);
    const requirements: Requirement[] | null = selling ? null : (dto.requirements ?? []).filter((r) => r.min != null || r.max != null).map((r) => {
      const m = metric(r.metricId);
      if (m.valueType !== 'QUANTITATIVE') throw new BadRequestException(`${m.name} is not a number, so describe it under additional conditions.`);
      if (r.min != null && r.max != null && r.min > r.max) throw new BadRequestException(`${m.name}: the minimum is above the maximum.`);
      return { metricId: m.id, name: m.name, unit: m.unit, min: r.min ?? null, max: r.max ?? null };
    });

    let place = { locationCity: dto.locationCity?.trim() ?? '', locationProvince: dto.locationProvince?.trim() ?? '' };
    if (selling) {
      if (!dto.receiptId) throw new BadRequestException('Choose the warehouse receipt for the goods you are auctioning.');
      const receipt = await db.warehouseReceipt.findUnique({ where: { id: dto.receiptId }, include: { warehouse: true } });
      if (!receipt || receipt.ownerId !== user.id) throw new BadRequestException('Choose one of your own warehouse receipts.');
      if (receipt.expiryDate <= closesAt) throw new BadRequestException('The storage period of this receipt ends before the auction closes. Extend it first.');
      place = { locationCity: receipt.warehouse.city, locationProvince: receipt.warehouse.province };
      if (dto.certificateId) {
        const c = await db.lotCertificate.findUnique({ where: { id: dto.certificateId } });
        if (!c || c.receiptId !== receipt.id || c.cropId !== crop.id) throw new BadRequestException('Choose a certificate issued for this crop and warehouse receipt.');
      }
    } else if (place.locationCity.length < 2 || place.locationProvince.length < 2) throw new BadRequestException('Enter the city and province where you need the goods.');

    const bank = await this.config.depositBank(cfg);
    if (!bank && (dto.participantDeposit || dto.creatorDeposit)) throw new BadRequestException('Deposits are not available yet, so leave them empty.');
    const window = dto.extensionWindowSec ?? cfg.extensionWindowSec, extension = dto.extensionSec ?? cfg.extensionSec;
    if ((window > 0) !== (extension > 0)) throw new BadRequestException('Give both the final period and the extra time, or set both to zero for no extension.');
    return {
      type: dto.type, title: dto.title.trim(), cropId: crop.id, category, variety: dto.variety?.trim() || null, stageName: dto.stageName?.trim() || null, unit: dto.unit.trim(), quantity: dto.quantity, quantityTons: tons(inTons), ...place,
      receiptId: selling ? dto.receiptId : null, certificateId: selling ? dto.certificateId ?? null : null, deliveryTerms: dto.deliveryTerms?.trim() || null, deliveryBy, transportBy: dto.transportBy,
      paymentTerms: normalizePaymentTerms(dto.paymentTerms) as any, conditions: dto.conditions?.trim() || null, openingPrice: dto.openingPrice, reservePrice: selling ? dto.reservePrice ?? null : null, limitPrice: dto.limitPrice ?? null,
      increment: dto.increment, allowPartial: !!dto.allowPartial, minBidQuantity: dto.allowPartial ? dto.minBidQuantity ?? null : null, startsAt, closesAt, scheduledCloseAt: closesAt,
      extensionWindowSec: window, extensionSec: extension, maxExtensions: window > 0 ? dto.maxExtensions ?? cfg.maxExtensions : null, tolerances: tolerances as any, requirements: requirements?.length ? (requirements as any) : Prisma.DbNull,
      inspectionDays: dto.inspectionDays, participantDeposit: dto.participantDeposit || null, creatorDeposit: dto.creatorDeposit || null,
    };
  }

  async create(user: Actor, dto: SaveAuctionDto, key?: string) {
    await this.config.requireEnabled();
    this.assertMayCreate(user, dto.type);
    await this.requireNotSuspended(user.id);
    const find = () => this.prisma.auction.findUnique({ where: { creatorId_clientRequestId: { creatorId: user.id, clientRequestId: key! } } });
    const again = key && (await find());
    if (again) return this.detail(again.id, user);
    const data = await this.build(this.prisma, user, dto);
    const id = await this.prisma.$transaction(async (tx) => {
      const a = await tx.auction.create({ data: { ...data, creatorId: user.id, clientRequestId: key } });
      await tx.auction.update({ where: { id: a.id }, data: { auctionNumber: formatDocumentNumber('AUC', a.auctionSeq, a.createdAt) } });
      await this.event(tx, a.id, 'CREATED', user.id);
      return a.id;
    }).catch(async (e: any) => { const same = e?.code === 'P2002' && key ? await find() : null; if (!same) throw e; return same.id; });
    return this.detail(id, user);
  }

  private async own(userId: string, id: string) {
    const a = await this.prisma.auction.findUnique({ where: { id } });
    if (!a || a.creatorId !== userId) throw new NotFoundException('Auction not found');
    return a;
  }

  async update(user: Actor, id: string, dto: SaveAuctionDto) {
    const a = await this.own(user.id, id);
    if (dto.type !== a.type) throw new BadRequestException('The auction type cannot be changed. Create a new auction instead.');
    const data = await this.build(this.prisma, user, dto);
    const r = await this.prisma.auction.updateMany({ where: { id, status: { in: EDITABLE as any } }, data });
    if (!r.count) throw new BadRequestException('Only a draft or a returned auction can be changed.');
    return this.detail(id, user);
  }

  private async assertCertified(db: Db, a: Auction) {
    if (a.type !== 'SELLER') return;
    const problem = await this.certificates.problem(db, a.certificateId, { receiptId: a.receiptId!, tons: a.quantityTons, until: a.closesAt });
    if (problem) throw new BadRequestException(problem);
  }

  /** Sends the auction to AgriConnect for approval and reserves the seller's goods. */
  async submit(user: Actor, id: string) {
    await this.config.requireEnabled();
    await this.requireNotSuspended(user.id);
    await this.own(user.id, id);
    const a = await this.prisma.$transaction(async (tx) => {
      const { auction, now } = await this.lock(tx, id);
      if (!EDITABLE.includes(auction.status)) throw new BadRequestException('This auction was already submitted.');
      if (auction.startsAt <= now) throw new BadRequestException('The start time has passed. Choose a later one.');
      await this.assertCertified(tx, auction);
      if (auction.type === 'SELLER') await this.stock.holdForAuction(tx, { receiptId: auction.receiptId!, sellerId: user.id, tons: auction.quantityTons, referenceType: 'auction', referenceId: id });
      await this.event(tx, id, 'SUBMITTED', user.id);
      return tx.auction.update({ where: { id }, data: { status: 'SUBMITTED', submittedAt: now, reviewNote: null, version: { increment: 1 } } });
    });
    await this.toAdmins(a, 'Auction to review', `${a.auctionNumber}: ${a.title}`);
    return this.detail(id, user);
  }

  /** AgriConnect approves (which publishes it and freezes its terms) or returns it with a reason. */
  async review(adminId: string, id: string, dto: ReviewAuctionDto) {
    const note = dto.note?.trim();
    if (dto.action === 'REJECT' && (!note || note.length < 5)) throw new BadRequestException('Say what has to change.');
    const cfg = await this.config.get();
    const a = await this.prisma.$transaction(async (tx) => {
      const { auction, now } = await this.lock(tx, id);
      if (auction.status !== 'SUBMITTED') throw new ConflictException('This auction is no longer waiting for review.');
      if (dto.action === 'REJECT') {
        await this.stock.release(tx, 'auction', id, adminId);
        await this.event(tx, id, 'REJECTED', adminId, { note });
        return tx.auction.update({ where: { id }, data: { status: 'REJECTED', reviewedAt: now, reviewedById: adminId, reviewNote: note, version: { increment: 1 } } });
      }
      if (auction.startsAt <= now) throw new BadRequestException('The start time has passed. Return the auction so a new time can be chosen.');
      await this.assertCertified(tx, auction);
      if (auction.creatorDeposit?.gt(0) && !(await tx.auctionDeposit.count({ where: { auctionId: id, userId: auction.creatorId, role: 'CREATOR', status: 'VERIFIED' } }))) throw new BadRequestException('The bank has not confirmed the creator\'s deposit yet.');
      await this.event(tx, id, 'SCHEDULED', adminId, { isPublic: true, note });
      return tx.auction.update({
        where: { id },
        data: { status: 'SCHEDULED', reviewedAt: now, reviewedById: adminId, reviewNote: note, rules: { text: cfg.publishedRules, decisionDays: cfg.decisionDays, caseResponseDays: cfg.caseResponseDays, depositInstitutionId: auction.participantDeposit?.gt(0) || auction.creatorDeposit?.gt(0) ? cfg.depositInstitutionId : null }, version: { increment: 1 } },
      });
    });
    await recordAudit(this.prisma, adminId, dto.action === 'APPROVE' ? 'auction_approved' : 'auction_returned', 'auction', id, { note });
    await this.notifications.notify(this.notice(a.creatorId, a, dto.action === 'APPROVE' ? 'Your auction is scheduled' : 'Your auction needs changes', dto.action === 'APPROVE' ? `${a.auctionNumber} starts at the published time.` : `${a.auctionNumber}: ${note}`));
    this.live.changed(id);
    return this.adminDetail(id);
  }

  /** The creator may cancel until the start; after that only AgriConnect, and never once there is a result. */
  async cancel(user: Actor, id: string, reason: string) {
    const admin = user.role === 'ADMIN';
    if (!admin) await this.own(user.id, id);
    const a = await this.prisma.$transaction(async (tx) => {
      const { auction, now } = await this.lock(tx, id);
      const early = ['DRAFT', 'SUBMITTED', 'REJECTED', 'SCHEDULED'].includes(auction.status) && (auction.status !== 'SCHEDULED' || auction.startsAt > now);
      if (!early && !(admin && ['SCHEDULED', 'LIVE', 'CLOSED'].includes(auction.status))) {
        throw new BadRequestException(['SCHEDULED', 'LIVE', 'CLOSED'].includes(auction.status) ? 'Bidding has started, so only AgriConnect can cancel this auction.' : 'This auction already has a result.');
      }
      return this.cancelLocked(tx, auction, now, user.id, reason.trim());
    });
    if (admin) await recordAudit(this.prisma, user.id, 'auction_cancelled', 'auction', id, { reason: reason.trim() });
    await this.afterCancel(a);
    return admin ? this.adminDetail(id) : this.detail(id, user);
  }

  async cancelLocked(tx: Tx, auction: Auction, now: Date, actorId: string | null, reason: string) {
    await this.releaseHolds(tx, auction, actorId);
    await this.event(tx, auction.id, 'CANCELLED', actorId, { isPublic: true, note: reason });
    return tx.auction.update({ where: { id: auction.id }, data: { status: 'CANCELLED', cancelReason: reason, closedAt: now, version: { increment: 1 } } });
  }
  async afterCancel(a: Auction) {
    this.live.changed(a.id);
    const body = `${a.auctionNumber}: ${a.cancelReason}`;
    await this.notifications.notify(this.notice(a.creatorId, a, 'Auction cancelled', body));
    await this.toParticipants(a, 'Auction cancelled', body);
  }

  /** Frees everything reserved for this auction: the seller's lot, or every offered lot. */
  async releaseHolds(tx: Tx, a: Auction, actorId: string | null) {
    await this.stock.release(tx, 'auction', a.id, actorId);
    const people = await tx.auctionParticipant.findMany({ where: { auctionId: a.id }, select: { id: true } });
    if (people.length) await tx.stockHold.updateMany({ where: { referenceType: 'auction_offer', referenceId: { in: people.map((p) => p.id) }, status: 'ACTIVE' }, data: { status: 'RELEASED', closedAt: new Date(), closedById: actorId } });
  }

  // ─── PUBLIC VIEWS ─────────────────────────────────────────────────────────
  /** What everyone watching sees change. Sent over the live connection, so it must never carry a name or the reserve price. */
  async snapshot(a: Auction, db: Db = this.prisma) {
    const [bids, participants, total, latest] = await Promise.all([
      this.standing(db, a.id), db.auctionParticipant.count({ where: { auctionId: a.id } }), db.auctionBid.count({ where: { auctionId: a.id } }),
      db.auctionBid.findMany({ where: { auctionId: a.id }, orderBy: { seq: 'desc' }, take: 15, include: { participant: { select: { number: true, blockedAt: true } } } }),
    ]);
    const selling = a.type === 'SELLER';
    const best = rank(bids, a.type)[0];
    const winning = selling ? allocate(bids, a.quantity) : [];
    const covered = winning.reduce((t, w) => t.add(w.quantity), new Prisma.Decimal(0));
    const next = nextPrice(a, bids);
    return {
      id: a.id, version: a.version, status: a.status, startsAt: a.startsAt, closesAt: a.closesAt, extensionCount: a.extensionCount, serverTime: new Date(),
      bestPrice: num(best?.price), bestBidder: best?.number ?? null, nextPrice: num(next), bids: total, bidders: bids.length, participants,
      uncoveredQuantity: selling ? Number(a.quantity.sub(covered)) : null, reserveMet: a.reservePrice ? !!best && best.price.gte(a.reservePrice) : null,
      recent: latest.map((b) => ({ seq: b.seq, bidder: b.participant.number, price: Number(b.price), quantity: Number(b.quantity), at: b.createdAt, voided: !!b.voidedAt || !!b.participant.blockedAt })),
      leaders: winning.map((w) => ({ bidder: (w.bid as any).number as number, price: Number(w.bid.price), quantity: Number(w.quantity) })),
    };
  }
  async snapshotById(id: string) {
    const a = await this.prisma.auction.findUnique({ where: { id } });
    if (!a || !(PUBLISHED as readonly string[]).includes(a.status)) throw new NotFoundException('Auction not found');
    return this.snapshot(a);
  }

  private card(a: Auction & { crop?: any }) {
    return {
      id: a.id, auctionNumber: a.auctionNumber, type: a.type, status: a.status, title: a.title, category: a.category, variety: a.variety, stageName: a.stageName, unit: a.unit, quantity: Number(a.quantity), quantityTons: Number(a.quantityTons),
      locationCity: a.locationCity, locationProvince: a.locationProvince, openingPrice: Number(a.openingPrice), increment: Number(a.increment), allowPartial: a.allowPartial, startsAt: a.startsAt, closesAt: a.closesAt, deliveryBy: a.deliveryBy, createdAt: a.createdAt,
    };
  }
  private async cards(rows: Auction[]) {
    const ids = rows.map((r) => r.id);
    if (!ids.length) return [];
    const crops = await this.prisma.crop.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.cropId))] } }, select: { id: true, name: true } });
    // One query for all cards: the best standing price and the number of bidders.
    const best = await this.prisma.$queryRaw<{ auctionId: string; high: Prisma.Decimal; low: Prisma.Decimal; bidders: number }[]>`
      SELECT "auctionId", MAX("price") AS high, MIN("price") AS low, COUNT(*)::int AS bidders FROM (
        SELECT DISTINCT ON (b."participantId") b."auctionId", b."price" FROM "auction_bids" b JOIN "auction_participants" p ON p."id" = b."participantId"
        WHERE b."auctionId" IN (${Prisma.join(ids)}) AND b."voidedAt" IS NULL AND p."blockedAt" IS NULL ORDER BY b."participantId", b."seq" DESC) s GROUP BY 1`;
    return rows.map((a) => {
      const b = best.find((x) => x.auctionId === a.id);
      return { ...this.card(a), cropName: crops.find((c) => c.id === a.cropId)?.name, bestPrice: num(a.type === 'SELLER' ? b?.high : b?.low), bidders: b?.bidders ?? 0 };
    });
  }

  async list(q: AuctionQueryDto) {
    const enabled = await this.config.enabled();
    const page = q.page ?? 1, limit = q.limit ?? 20;
    if (!enabled) return { enabled, data: [], meta: { total: 0, page, limit, totalPages: 0 } };
    const statuses = q.phase === 'LIVE' ? ['LIVE'] : q.phase === 'UPCOMING' ? ['SCHEDULED'] : q.phase === 'FINISHED' ? FINISHED : ['LIVE', 'SCHEDULED'];
    const where: Prisma.AuctionWhereInput = {
      status: { in: statuses as any }, ...(q.type && { type: q.type }), ...(q.category && { category: q.category }),
      ...(q.search?.trim() && { OR: ['title', 'variety', 'locationCity', 'auctionNumber'].map((f) => ({ [f]: { contains: q.search!.trim(), mode: 'insensitive' } })) as any }),
    };
    const orderBy: any = q.phase === 'FINISHED' ? { closedAt: 'desc' } : q.phase === 'UPCOMING' ? { startsAt: 'asc' } : [{ status: 'desc' }, { closesAt: 'asc' }]; // LIVE sorts after SCHEDULED in the enum
    const [rows, total] = await Promise.all([this.prisma.auction.findMany({ where, orderBy, skip: (page - 1) * limit, take: limit }), this.prisma.auction.count({ where })]);
    return { enabled, data: await this.cards(rows), meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  async detail(id: string, viewer?: Actor) {
    const a = await this.prisma.auction.findUnique({
      where: { id }, include: { certificate: { include: { receipt: { select: { receiptNumber: true } } } }, receipt: { select: { receiptNumber: true, warehouse: { select: { name: true, city: true, province: true } } } }, events: { where: { isPublic: true }, orderBy: { createdAt: 'desc' }, take: 50 } },
    });
    const isCreator = !!a && a.creatorId === viewer?.id;
    if (!a || (!isCreator && !(PUBLISHED as readonly string[]).includes(a.status))) throw new NotFoundException('Auction not found');
    const [crop, snapshot, me] = await Promise.all([this.prisma.crop.findUnique({ where: { id: a.cropId }, select: { name: true, slug: true } }), this.snapshot(a), viewer ? this.mine(a, viewer) : null]);
    const { depositInstitutionId, ...rules } = (a.rules as any) ?? {};
    return {
      ...this.card(a), cropId: a.cropId, cropName: crop?.name, deliveryTerms: a.deliveryTerms, transportBy: a.transportBy, paymentTerms: a.paymentTerms, paymentTermsText: describeTerms(a.paymentTerms as any), conditions: a.conditions,
      limitPrice: num(a.limitPrice), hasReserve: !!a.reservePrice, minBidQuantity: num(a.minBidQuantity), extensionWindowSec: a.extensionWindowSec, extensionSec: a.extensionSec, maxExtensions: a.maxExtensions, scheduledCloseAt: a.scheduledCloseAt,
      tolerances: a.tolerances as unknown as Tolerance[], requirements: a.requirements as unknown as Requirement[] | null, inspectionDays: a.inspectionDays, participantDeposit: num(a.participantDeposit), rules, outcomeNote: a.outcomeNote, cancelReason: a.cancelReason, closedAt: a.closedAt, decideBy: a.decideBy,
      warehouse: a.receipt?.warehouse ?? null, certificate: a.certificate ? { ...this.certificates.shape(a.certificate), receiptId: undefined, receiptNumber: undefined } : null,
      live: snapshot, events: a.events.map((e) => ({ type: e.type, note: e.note, at: e.createdAt })), me,
      ...(isCreator && { own: { receiptId: a.receiptId, receiptNumber: a.receipt?.receiptNumber, certificateId: a.certificateId, reservePrice: num(a.reservePrice), creatorDeposit: num(a.creatorDeposit), reviewNote: a.reviewNote, submittedAt: a.submittedAt } }),
    };
  }

  /** The viewer's own position. Only ever returned to that person. */
  private async mine(a: Auction, viewer: Actor) {
    const [p, suspended] = await Promise.all([this.prisma.auctionParticipant.findUnique({ where: { auctionId_userId: { auctionId: a.id, userId: viewer.id } } }), this.prisma.auctionSuspension.findUnique({ where: { userId: viewer.id } })]);
    const isCreator = a.creatorId === viewer.id;
    const eligible = !isCreator && !suspended && (a.type === 'SELLER' ? BUYER_ROLES : SELLER_ROLES).includes(viewer.role);
    const bids = await this.standing(this.prisma, a.id);
    const own = p ? bids.find((b) => b.participantId === p.id) : undefined;
    const deposits = await this.prisma.auctionDeposit.findMany({ where: { auctionId: a.id, userId: viewer.id }, orderBy: { createdAt: 'desc' } });
    const awards = await this.prisma.auctionAward.findMany({ where: { auctionId: a.id, OR: [{ sellerId: viewer.id }, { buyerId: viewer.id }] }, select: { id: true, awardNumber: true, orderId: true, status: true, quantity: true, price: true, amount: true } });
    const won = own && a.type === 'SELLER' ? allocate(bids, a.quantity).find((w) => w.bid.id === own.id) : undefined;
    return {
      isCreator, eligible, suspended: suspended?.reason ?? null, joined: !!p, bidder: p?.number ?? null, blocked: p?.blockedReason ?? null,
      bid: own ? { id: own.id, price: Number(own.price), quantity: Number(own.quantity), acceptsPartial: own.acceptsPartial, certificateId: own.certificateId } : null, winningQuantity: won ? Number(won.quantity) : 0,
      nextPrice: num(nextPrice(a, bids, own)),
      depositRequired: num(isCreator ? a.creatorDeposit : a.participantDeposit) ?? 0, deposits: deposits.map((d) => ({ id: d.id, depositNumber: d.depositNumber, amount: Number(d.amount), status: d.status, statusNote: d.statusNote, reference: d.reference, paidOn: d.paidOn, outcomeReference: d.outcomeReference })),
      awards: awards.map((w) => ({ ...w, quantity: Number(w.quantity), price: Number(w.price), amount: Number(w.amount) })),
    };
  }

  /** Every bid ever made, newest first, under bidder numbers instead of names. */
  async bidHistory(id: string, viewer?: Actor) {
    const a = await this.prisma.auction.findUnique({ where: { id }, select: { status: true, creatorId: true } });
    if (!a || !(PUBLISHED as readonly string[]).includes(a.status)) throw new NotFoundException('Auction not found');
    const rows = await this.prisma.auctionBid.findMany({ where: { auctionId: id }, orderBy: { seq: 'desc' }, take: 200, include: { participant: { select: { number: true, userId: true, blockedAt: true } } } });
    return rows.map((b) => ({ id: b.id, seq: b.seq, bidder: b.participant.number, price: Number(b.price), quantity: Number(b.quantity), at: b.createdAt, voided: !!b.voidedAt || !!b.participant.blockedAt, voidReason: b.voidReason, mine: !!viewer && b.participant.userId === viewer.id }));
  }

  /** Procurement: the offers a buyer chooses from, with each certified lot. Closed first, so nobody can pass on live offers. */
  async offers(user: Actor, id: string) {
    const a = await this.prisma.auction.findUnique({ where: { id } });
    if (!a || a.type !== 'PROCUREMENT' || (a.creatorId !== user.id && user.role !== 'ADMIN')) throw new NotFoundException('Auction not found');
    if (['DRAFT', 'SUBMITTED', 'REJECTED', 'SCHEDULED', 'LIVE'].includes(a.status)) throw new BadRequestException('You can compare the offers once the auction closes.');
    const bids = rank(await this.standing(this.prisma, id), 'PROCUREMENT');
    const certs = await this.prisma.lotCertificate.findMany({ where: { id: { in: bids.map((b) => b.certificateId!).filter(Boolean) } }, include: { receipt: { select: { warehouse: { select: { city: true, province: true } } } } } });
    return Promise.all(bids.map(async (b) => {
      const c = certs.find((x) => x.id === b.certificateId);
      return {
        id: b.id, bidder: b.number, price: Number(b.price), quantity: Number(b.quantity), amount: Number(b.price.mul(b.quantity).toDecimalPlaces(2)), acceptsPartial: b.acceptsPartial, note: b.note, at: b.createdAt, from: c?.receipt.warehouse ?? null,
        certificate: c ? { ...this.certificates.shape(c), receiptId: undefined, receiptNumber: undefined } : null, problem: a.status === 'CLOSED' ? await this.certificates.problem(this.prisma, b.certificateId, { receiptId: b.receiptId!, tons: b.quantityTons }) : null,
      };
    }));
  }

  // ─── DASHBOARDS ───────────────────────────────────────────────────────────
  async dashboard(userId: string) {
    const [created, joined, awards, cases] = await Promise.all([
      this.prisma.auction.findMany({ where: { creatorId: userId }, orderBy: { createdAt: 'desc' }, take: 100 }),
      this.prisma.auctionParticipant.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 100, include: { auction: true } }),
      this.prisma.auctionAward.findMany({ where: { OR: [{ sellerId: userId }, { buyerId: userId }] }, orderBy: { createdAt: 'desc' }, take: 100, include: { auction: { select: { id: true, title: true, unit: true, type: true } }, order: { select: { id: true, orderNumber: true, status: true } } } }),
      this.prisma.qualityCase.findMany({ where: { award: { OR: [{ sellerId: userId }, { buyerId: userId }] } }, orderBy: { createdAt: 'desc' }, take: 50, include: { award: { select: { buyerId: true, awardNumber: true, auction: { select: { title: true } } } } } }),
    ]);
    const mine = await this.cards(created);
    const others = await this.cards(joined.map((j) => j.auction));
    const participated = others.map((c) => {
      const won = awards.some((w) => w.auctionId === c.id);
      return { ...c, bidder: joined.find((j) => j.auctionId === c.id)?.number, result: won ? 'WON' : ['AWARDED', 'PARTIALLY_AWARDED', 'UNSUCCESSFUL'].includes(c.status) ? 'LOST' : null };
    });
    const openOrder = ['PENDING', 'CONFIRMED', 'IN_TRANSIT', 'DELIVERED', 'DISPUTED'];
    const shaped = awards.map((w) => ({ id: w.id, awardNumber: w.awardNumber, auctionId: w.auctionId, title: w.auction.title, unit: w.auction.unit, side: w.buyerId === userId ? 'BUYER' : 'SELLER', quantity: Number(w.quantity), price: Number(w.price), amount: Number(w.amount), status: w.status, order: w.order, createdAt: w.createdAt }));
    return {
      enabled: await this.config.enabled(), created: mine, participated, awards: shaped,
      cases: cases.map((c) => ({ id: c.id, caseNumber: c.caseNumber, status: c.status, title: c.award.auction.title, awardNumber: c.award.awardNumber, side: c.award.buyerId === userId ? 'BUYER' : 'SELLER', decision: c.decision, createdAt: c.createdAt })),
      totals: {
        upcoming: [...mine, ...participated].filter((x) => x.status === 'SCHEDULED').length, live: [...mine, ...participated].filter((x) => x.status === 'LIVE').length, participated: participated.length,
        won: participated.filter((x) => x.result === 'WON').length, lost: participated.filter((x) => x.result === 'LOST').length, created: mine.length,
        pendingSettlement: shaped.filter((w) => w.status === 'CONFIRMED' && openOrder.includes(w.order?.status ?? '')).length, openCases: cases.filter((c) => !['WITHIN_TOLERANCE', 'RESOLVED', 'CANCELLED'].includes(c.status)).length,
      },
    };
  }

  async adminList(status?: string) {
    const [rows, counts, cases, awards] = await Promise.all([
      this.prisma.auction.findMany({ where: status ? { status: status as any } : { status: { not: 'DRAFT' } }, orderBy: { updatedAt: 'desc' }, take: 200, include: { creator: { select: { profile: { select: { fullName: true } } } } } }),
      this.prisma.auction.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.qualityCase.count({ where: { status: { in: ['DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW'] } } }),
      this.prisma.auctionAward.aggregate({ where: { status: 'CONFIRMED' }, _sum: { amount: true }, _count: { _all: true } }),
    ]);
    const cards = await this.cards(rows);
    return { data: cards.map((c, i) => ({ ...c, creatorName: rows[i].creator.profile?.fullName ?? 'User', submittedAt: rows[i].submittedAt })), counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])), openCases: cases, awarded: { count: awards._count._all, amount: num(awards._sum.amount) ?? 0 } };
  }

  /** Staff see names, the reserve price and the full trail. */
  async adminDetail(id: string) {
    const a = await this.prisma.auction.findUnique({
      where: { id },
      include: {
        certificate: { include: { receipt: { select: { receiptNumber: true } } } }, receipt: { select: { receiptNumber: true, warehouse: { select: { name: true, city: true } } } }, creator: { select: { id: true, role: true, agriConnectSeq: true, profile: { select: { fullName: true } } } },
        participants: { orderBy: { number: 'asc' }, include: { user: { select: { role: true, profile: { select: { fullName: true } } } } } }, bids: { orderBy: { seq: 'desc' }, take: 500, include: { participant: { select: { number: true } } } },
        events: { orderBy: { createdAt: 'desc' }, take: 200 }, deposits: { orderBy: { createdAt: 'desc' } }, awards: { include: { order: { select: { id: true, orderNumber: true, status: true } } } },
      },
    });
    if (!a) throw new NotFoundException('Auction not found');
    const crop = await this.prisma.crop.findUnique({ where: { id: a.cropId }, select: { name: true } });
    const name = (userId: string) => (userId === a.creatorId ? a.creator.profile?.fullName : a.participants.find((p) => p.userId === userId)?.user.profile?.fullName) ?? 'User';
    return {
      ...this.card(a), cropName: crop?.name, reservePrice: num(a.reservePrice), limitPrice: num(a.limitPrice), minBidQuantity: num(a.minBidQuantity), deliveryTerms: a.deliveryTerms, transportBy: a.transportBy, paymentTermsText: describeTerms(a.paymentTerms as any), conditions: a.conditions, tolerances: a.tolerances, requirements: a.requirements,
      extensionWindowSec: a.extensionWindowSec, extensionSec: a.extensionSec, maxExtensions: a.maxExtensions, inspectionDays: a.inspectionDays, participantDeposit: num(a.participantDeposit), creatorDeposit: num(a.creatorDeposit), reviewNote: a.reviewNote, outcomeNote: a.outcomeNote, cancelReason: a.cancelReason,
      creator: { id: a.creator.id, name: name(a.creatorId), role: a.creator.role }, receipt: a.receipt, certificate: a.certificate ? this.certificates.shape(a.certificate) : null,
      certificateProblem: a.type === 'SELLER' && ['SUBMITTED', 'SCHEDULED', 'LIVE'].includes(a.status) ? await this.certificates.problem(this.prisma, a.certificateId, { receiptId: a.receiptId!, tons: a.quantityTons, until: a.closesAt }) : null, live: await this.snapshot(a),
      participants: a.participants.map((p) => ({ id: p.id, userId: p.userId, number: p.number, name: p.user.profile?.fullName ?? 'User', role: p.user.role, joinedAt: p.createdAt, blockedReason: p.blockedReason })),
      bids: a.bids.map((b) => ({ id: b.id, seq: b.seq, bidder: b.participant.number, price: Number(b.price), quantity: Number(b.quantity), at: b.createdAt, voidReason: b.voidReason })),
      events: a.events.map((e) => ({ type: e.type, note: e.note, at: e.createdAt, by: e.actorId ? name(e.actorId) : 'System' })),
      deposits: a.deposits.map((d) => ({ id: d.id, depositNumber: d.depositNumber, name: name(d.userId), role: d.role, amount: Number(d.amount), status: d.status })),
      awards: a.awards.map((w) => ({ id: w.id, awardNumber: w.awardNumber, seller: name(w.sellerId), buyer: name(w.buyerId), quantity: Number(w.quantity), price: Number(w.price), amount: Number(w.amount), status: w.status, reason: w.reason, voidReason: w.voidReason, faultParty: w.faultParty, problemNote: w.problemNote, order: w.order })),
    };
  }

  // ─── ADMIN: PEOPLE AND CROPS ──────────────────────────────────────────────
  async suspensions() {
    const rows = await this.prisma.auctionSuspension.findMany({ orderBy: { createdAt: 'desc' } });
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, role: true, profile: { select: { fullName: true } } } });
    return rows.map((r) => ({ userId: r.userId, reason: r.reason, createdAt: r.createdAt, name: users.find((u) => u.id === r.userId)?.profile?.fullName ?? 'User', role: users.find((u) => u.id === r.userId)?.role }));
  }

  /** Bars someone from auctions and removes their bids from any that are still open. Finished awards are not touched. */
  async suspend(adminId: string, userId: string, reason: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (!user || !BUYER_ROLES.includes(user.role as UserRole)) throw new NotFoundException('User not found');
    await this.prisma.auctionSuspension.upsert({ where: { userId }, create: { userId, reason: reason.trim(), createdById: adminId }, update: { reason: reason.trim(), createdById: adminId } });
    const open = await this.prisma.auctionParticipant.findMany({ where: { userId, blockedAt: null, auction: { status: { in: ['SCHEDULED', 'LIVE', 'CLOSED'] } } } });
    for (const p of open) await this.block(p.auctionId, p.id, adminId, reason.trim());
    await recordAudit(this.prisma, adminId, 'auction_user_suspended', 'user', userId, { reason: reason.trim() });
    await this.notifications.notify({ userId, type: NotificationType.AUCTION_UPDATE, title: 'You can no longer take part in auctions', body: reason.trim(), data: destination('/auctions') });
    return { suspended: true };
  }
  async unsuspend(adminId: string, userId: string) {
    const r = await this.prisma.auctionSuspension.deleteMany({ where: { userId } });
    if (r.count) await recordAudit(this.prisma, adminId, 'auction_user_restored', 'user', userId, {});
    return { suspended: false };
  }

  async block(auctionId: string, participantId: string, actorId: string | null, reason: string) {
    const done = await this.prisma.$transaction(async (tx) => {
      const { auction, now } = await this.lock(tx, auctionId);
      if (!['SCHEDULED', 'LIVE', 'CLOSED'].includes(auction.status)) return false;
      const r = await tx.auctionParticipant.updateMany({ where: { id: participantId, auctionId, blockedAt: null }, data: { blockedAt: now, blockedReason: reason } });
      if (!r.count) return false;
      await this.stock.release(tx, 'auction_offer', participantId, actorId);
      const p = await tx.auctionParticipant.findUniqueOrThrow({ where: { id: participantId } });
      await this.event(tx, auctionId, 'PARTICIPANT_REMOVED', actorId, { isPublic: true, note: `Bidder ${p.number} was removed from this auction.` });
      await tx.auction.update({ where: { id: auctionId }, data: { version: { increment: 1 } } });
      return true;
    });
    if (done) this.live.changed(auctionId);
    return done;
  }

  async crops() {
    const crops = await this.prisma.crop.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { stages: { where: { isActive: true }, orderBy: { sortOrder: 'asc' } }, metrics: { where: { metric: { status: 'APPROVED', isActive: true } }, orderBy: { sortOrder: 'asc' }, include: { metric: true } } } });
    return crops.map((c) => ({ id: c.id, name: c.name, slug: c.slug, category: c.categorySlug ?? c.slug, stages: c.stages.map((s) => ({ id: s.id, name: s.name })), metrics: c.metrics.map((m) => ({ id: m.metric.id, name: m.metric.name, unit: m.metric.unit, valueType: m.metric.valueType, required: m.auctionRequired })) }));
  }
  async setRequiredMetrics(adminId: string, cropId: string, metricIds: string[]) {
    const links = await this.prisma.cropMetric.findMany({ where: { cropId } });
    if (!links.length) throw new NotFoundException('Crop not found');
    if (metricIds.some((id) => !links.some((l) => l.metricId === id))) throw new BadRequestException('Choose from the measurements of this crop.');
    await this.prisma.$transaction([
      this.prisma.cropMetric.updateMany({ where: { cropId, metricId: { notIn: metricIds } }, data: { auctionRequired: false } }),
      this.prisma.cropMetric.updateMany({ where: { cropId, metricId: { in: metricIds } }, data: { auctionRequired: true } }),
    ]);
    await recordAudit(this.prisma, adminId, 'auction_required_metrics_set', 'crop', cropId, { metricIds });
    return (await this.crops()).find((c) => c.id === cropId);
  }

  /** Everything the create-auction form needs. */
  async formOptions(user: Actor) {
    const cfg = await this.config.get();
    const [crops, bank, receipts, units] = await Promise.all([
      this.crops(), this.config.depositBank(cfg),
      this.prisma.warehouseReceipt.findMany({ where: { ownerId: user.id, status: 'ACTIVE' }, orderBy: { createdAt: 'desc' }, include: { warehouse: { select: { name: true, city: true, province: true } }, certificates: { orderBy: { issuedAt: 'desc' } } } }),
      this.prisma.unit.findMany({ where: { isActive: true }, select: { name: true, symbol: true }, orderBy: { name: 'asc' } }),
    ]);
    const index = await UnitIndex.load(this.prisma);
    return {
      enabled: await this.config.enabled(), crops: crops.filter((c) => c.metrics.some((m) => m.required)), depositBank: bank?.name ?? null, canSell: SELLER_ROLES.includes(user.role), canProcure: BUYER_ROLES.includes(user.role),
      defaults: { minDurationMinutes: cfg.minDurationMinutes, maxDurationDays: cfg.maxDurationDays, extensionWindowSec: cfg.extensionWindowSec, extensionSec: cfg.extensionSec, maxExtensions: cfg.maxExtensions, inspectionDays: cfg.inspectionDays }, publishedRules: cfg.publishedRules,
      units: [...new Map(units.filter((u) => index.toTons(1, u.name) != null).map((u) => [u.name.toLowerCase(), u])).values()],
      receipts: await Promise.all(receipts.map(async (r) => ({
        id: r.id, receiptNumber: r.receiptNumber, commodity: r.commodity, variety: r.variety, expiryDate: r.expiryDate, warehouse: r.warehouse, availableTons: Number((await this.stock.position(this.prisma, r.id)).available),
        certificates: await Promise.all(r.certificates.map(async (c) => ({ ...this.certificates.shape(c), problem: await this.certificates.problem(this.prisma, c.id, { receiptId: r.id, tons: new Prisma.Decimal(0) }) }))),
      }))),
    };
  }
}
