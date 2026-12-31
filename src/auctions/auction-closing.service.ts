// Starting and closing auctions, choosing winners and turning each award into a normal order.
//
// Everything runs under the auction's row lock and checks the status again, so running the same job twice, or on two
// servers at once, changes nothing the second time. No bid can slip in: bids need the same lock and check the closing time.
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Auction, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { StorageService } from '../common/storage/storage.service';
import { StockService, tons } from '../stock/stock.service';
import { UnitIndex } from '../catalog/unit-index';
import { recordAudit } from '../common/utils/audit.util';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { pdfDate, renderPdfDocument } from '../common/pdf/pdf.util';
import { describeTerms, normalizePaymentTerms } from '../offers/terms/payment-terms';
import { LotCertificatesService } from './lot-certificates.service';
import { AuctionLiveService } from './auction-live.service';
import { Actor, AuctionsService } from './auctions.service';
import { AuctionDepositsService } from './auction-deposits.service';
import { AwardDto, VoidAwardDto } from './auctions.dto';
import { allocate, money, qty, rank, Tolerance } from './auction-rules.util';
import { voidAward } from './auction-order.util';

type Tx = Prisma.TransactionClient;
const LONG = { maxWait: 15_000, timeout: 30_000 };
const DAY = 86_400_000;
type Standing = Awaited<ReturnType<AuctionsService['standing']>>[number];

@Injectable()
export class AuctionClosingService {
  constructor(
    private prisma: PrismaService, private notifications: NotificationsService, private settings: SettingsService, private storage: StorageService, private stock: StockService,
    private auctions: AuctionsService, private certificates: LotCertificatesService, private deposits: AuctionDepositsService, private live: AuctionLiveService,
  ) {}

  // ─── START ────────────────────────────────────────────────────────────────
  async start(id: string) {
    const a = await this.prisma.$transaction(async (tx) => {
      const { auction, now } = await this.auctions.lock(tx, id);
      if (auction.status !== 'SCHEDULED' || auction.startsAt > now) return null;
      if (auction.closesAt <= now) return this.auctions.cancelLocked(tx, auction, now, null, 'The auction could not be started in time.');
      const problem = (await this.creatorProblem(tx, auction)) ?? (auction.type === 'SELLER' ? await this.certificates.problem(tx, auction.certificateId, { receiptId: auction.receiptId!, tons: auction.quantityTons, until: auction.closesAt }) : null);
      if (problem) return this.auctions.cancelLocked(tx, auction, now, null, problem);
      await this.auctions.event(tx, id, 'STARTED', null, { isPublic: true });
      return tx.auction.update({ where: { id }, data: { status: 'LIVE', startedAt: now, version: { increment: 1 } } });
    }, LONG);
    if (!a) return false;
    if (a.status === 'CANCELLED') await this.auctions.afterCancel(a);
    else {
      this.live.changed(id);
      await this.auctions.toParticipants(a, 'Auction is live', `${a.auctionNumber}: ${a.title}. Bidding is open.`);
      await this.notifications.notify(this.auctions.notice(a.creatorId, a, 'Your auction is live', `${a.auctionNumber}: ${a.title}`));
    }
    return true;
  }

  private async creatorProblem(tx: Tx, a: Auction) {
    const u = await tx.user.findUnique({ where: { id: a.creatorId }, select: { isActive: true, kycStatus: true } });
    const barred = await tx.auctionSuspension.count({ where: { userId: a.creatorId } });
    return !u?.isActive || u.kycStatus !== 'APPROVED' || barred ? 'The account that created this auction can no longer trade.' : null;
  }

  // ─── CLOSE ────────────────────────────────────────────────────────────────
  async close(id: string) {
    const feePct = await this.settings.getPlatformFeePct();
    const a = await this.prisma.$transaction(async (tx) => {
      const { auction, now } = await this.auctions.lock(tx, id);
      if (auction.status !== 'LIVE' || auction.closesAt > now) return null;
      const problem = (await this.creatorProblem(tx, auction)) ?? (auction.type === 'SELLER' ? await this.certificates.problem(tx, auction.certificateId, { receiptId: auction.receiptId!, tons: auction.quantityTons, until: auction.scheduledCloseAt }) : null);
      if (problem) return this.auctions.cancelLocked(tx, auction, now, null, problem);
      const bids = await this.usable(tx, auction, now);
      if (auction.type === 'PROCUREMENT') {
        if (!bids.length) return this.finish(tx, auction, now, 'UNSUCCESSFUL', 'No offers were made.');
        const days = (auction.rules as any)?.decisionDays ?? 3;
        await this.auctions.event(tx, id, 'CLOSED', null, { isPublic: true });
        return tx.auction.update({ where: { id }, data: { status: 'CLOSED', closedAt: now, decideBy: new Date(now.getTime() + days * DAY), version: { increment: 1 } } });
      }
      const won = allocate(bids, auction.quantity, auction.reservePrice);
      if (!won.length) return this.finish(tx, auction, now, 'UNSUCCESSFUL', bids.length ? 'The reserve price was not met.' : 'No bids were made.');
      const index = await UnitIndex.load(tx);
      let left = auction.quantityTons;
      for (const w of won) {
        const exact = w.quantity.eq(auction.quantity) ? auction.quantityTons : tons(index.toTons(Number(w.quantity), auction.unit, auction.category) ?? 0);
        const share = Prisma.Decimal.min(exact, left); // rounding can never take more than was reserved
        left = left.sub(share);
        const bid = w.bid as Standing;
        await this.award(tx, auction, { bid, quantity: w.quantity, tons: share, sellerId: auction.creatorId, buyerId: bid.userId, receiptId: auction.receiptId!, certificateId: auction.certificateId!, from: { type: 'auction', id }, feePct, actorId: bid.userId });
      }
      const total = won.reduce((t, w) => t.add(w.quantity), new Prisma.Decimal(0));
      return this.finish(tx, auction, now, total.gte(auction.quantity) ? 'AWARDED' : 'PARTIALLY_AWARDED', total.gte(auction.quantity) ? null : `${total} of ${auction.quantity} ${auction.unit} were sold.`);
    }, LONG);
    if (!a) return false;
    if (a.status === 'CANCELLED') await this.auctions.afterCancel(a);
    else if (a.status === 'CLOSED') { this.live.changed(id); await this.tellClosed(a); } else await this.tellResult(a);
    await this.deposits.settle(id);
    return true;
  }

  /** Bids from accounts that were closed or lost their approval since bidding do not count. */
  private async usable(tx: Tx, a: Auction, now: Date) {
    const bids = await this.auctions.standing(tx, a.id);
    const users = await tx.user.findMany({ where: { id: { in: bids.map((b) => b.userId) }, isActive: true, kycStatus: 'APPROVED' }, select: { id: true } });
    const gone = bids.filter((b) => !users.some((u) => u.id === b.userId));
    for (const b of gone) {
      await tx.auctionParticipant.update({ where: { id: b.participantId }, data: { blockedAt: now, blockedReason: 'The account can no longer trade.' } });
      await this.stock.release(tx, 'auction_offer', b.participantId);
      await this.auctions.event(tx, a.id, 'PARTICIPANT_REMOVED', null, { isPublic: true, note: `Bidder ${b.number} was removed: the account can no longer trade.` });
    }
    return bids.filter((b) => !gone.includes(b));
  }

  /** Records the result and frees every reservation that did not become an award. */
  private async finish(tx: Tx, a: Auction, now: Date, status: 'AWARDED' | 'PARTIALLY_AWARDED' | 'UNSUCCESSFUL', note: string | null, actorId: string | null = null) {
    await this.auctions.releaseHolds(tx, a, actorId);
    await this.auctions.event(tx, a.id, status, actorId, { isPublic: true, note: note ?? undefined });
    return tx.auction.update({ where: { id: a.id }, data: { status, closedAt: a.closedAt ?? now, outcomeNote: note, version: { increment: 1 } } });
  }

  // ─── PROCUREMENT DECISION ─────────────────────────────────────────────────
  async decide(user: Actor, id: string, dto: AwardDto) {
    const feePct = await this.settings.getPlatformFeePct();
    const a = await this.prisma.$transaction(async (tx) => {
      const { auction, now } = await this.auctions.lock(tx, id);
      if (auction.creatorId !== user.id || auction.type !== 'PROCUREMENT') throw new NotFoundException('Auction not found');
      if (auction.status !== 'CLOSED') throw new BadRequestException('Offers can only be accepted after the auction closes and before a result is recorded.');
      if (auction.decideBy! <= now) throw new BadRequestException('The time to accept these offers has passed.');
      const bids = rank(await this.usable(tx, auction, now), 'PROCUREMENT');
      if (new Set(dto.awards.map((x) => x.bidId)).size !== dto.awards.length) throw new BadRequestException('Each offer can be chosen only once.');
      if (dto.awards.length > 1 && !auction.allowPartial) throw new BadRequestException('This auction is for the full quantity from one seller.');
      const index = await UnitIndex.load(tx);
      let total = new Prisma.Decimal(0);
      const chosen = dto.awards.map((x) => {
        const bid = bids.find((b) => b.id === x.bidId);
        if (!bid) throw new BadRequestException('One of these offers no longer stands. Refresh and choose again.');
        const quantity = x.quantity == null ? bid.quantity : qty(x.quantity);
        if (quantity.gt(bid.quantity)) throw new BadRequestException(`Bidder ${bid.number} offered only ${bid.quantity} ${auction.unit}.`);
        if (quantity.lt(bid.quantity) && !bid.acceptsPartial) throw new BadRequestException(`Bidder ${bid.number} offered the full ${bid.quantity} ${auction.unit} only.`);
        total = total.add(quantity);
        return { bid, quantity };
      });
      if (total.gt(auction.quantity)) throw new BadRequestException(`You asked for ${auction.quantity} ${auction.unit}, but chose ${total}.`);
      for (const { bid, quantity } of chosen) {
        const problem = await this.certificates.problem(tx, bid.certificateId, { receiptId: bid.receiptId!, tons: bid.quantityTons });
        if (problem) throw new BadRequestException(`Bidder ${bid.number}: ${problem}`);
        const share = quantity.eq(bid.quantity) ? bid.quantityTons : Prisma.Decimal.min(tons(index.toTons(Number(quantity), auction.unit, auction.category) ?? 0), bid.quantityTons);
        await this.award(tx, auction, { bid, quantity, tons: share, sellerId: bid.userId, buyerId: user.id, receiptId: bid.receiptId!, certificateId: bid.certificateId!, from: { type: 'auction_offer', id: bid.participantId }, feePct, actorId: user.id, reason: dto.reason.trim() });
      }
      return this.finish(tx, auction, now, total.gte(auction.quantity) ? 'AWARDED' : 'PARTIALLY_AWARDED', total.gte(auction.quantity) ? null : `${total} of ${auction.quantity} ${auction.unit} were bought.`, user.id);
    }, LONG);
    await this.tellResult(a);
    await this.deposits.settle(id);
    return this.auctions.detail(id, user);
  }

  /** The buyer accepts no offer, or did not decide in time. */
  async noAward(id: string, user: Actor | null, reason: string) {
    const a = await this.prisma.$transaction(async (tx) => {
      const { auction, now } = await this.auctions.lock(tx, id);
      if (user && (auction.creatorId !== user.id || auction.type !== 'PROCUREMENT')) throw new NotFoundException('Auction not found');
      if (auction.status !== 'CLOSED' || (!user && auction.decideBy! > now)) { if (user) throw new BadRequestException('There are no open offers to decline.'); return null; }
      return this.finish(tx, auction, now, 'UNSUCCESSFUL', reason, user?.id ?? null);
    }, LONG);
    if (!a) return false;
    await this.tellResult(a);
    await this.deposits.settle(id);
    return user ? this.auctions.detail(id, user) : true;
  }

  // ─── AWARD -> ORDER ───────────────────────────────────────────────────────
  // The order system works from a listing and an accepted offer, so each award gets its own, already accepted. That listing is
  // SOLD from the start and never appears on the marketplace.
  private async award(tx: Tx, a: Auction, w: { bid: Standing; quantity: Prisma.Decimal; tons: Prisma.Decimal; sellerId: string; buyerId: string; receiptId: string; certificateId: string; from: { type: string; id: string }; feePct: number; actorId: string; reason?: string }) {
    const amount = money(w.bid.price.mul(w.quantity));
    const fee = money(amount.mul(w.feePct).div(100));
    const now = new Date();
    const [award, receipt, cert, crop] = await Promise.all([
      tx.auctionAward.create({ data: { auctionId: a.id, participantId: w.bid.participantId, bidId: w.bid.id, sellerId: w.sellerId, buyerId: w.buyerId, receiptId: w.receiptId, certificateId: w.certificateId, quantity: w.quantity, quantityTons: w.tons, price: w.bid.price, amount, reason: w.reason } }),
      tx.warehouseReceipt.findUniqueOrThrow({ where: { id: w.receiptId }, include: { warehouse: { select: { city: true, province: true } } } }),
      tx.lotCertificate.findUniqueOrThrow({ where: { id: w.certificateId } }), tx.crop.findUniqueOrThrow({ where: { id: a.cropId } }),
    ]);
    const awardNumber = formatDocumentNumber('AWD', award.awardSeq, award.createdAt);
    await this.stock.moveHold(tx, w.from, { type: 'auction_award', id: award.id, kind: 'AUCTION' }, w.tons, w.actorId);
    const quantity = Number(w.quantity);
    const terms = normalizePaymentTerms(a.paymentTerms);
    const product = await tx.product.create({
      data: {
        sellerId: w.sellerId, category: a.category, name: `${cert.variety} ${crop.name}`.trim(), description: `Sold in auction ${a.auctionNumber}, certificate ${cert.certificateNumber}.`, quantity: 0, unit: a.unit, askingPrice: w.bid.price, minOrderQty: quantity,
        locationCity: receipt.warehouse.city, locationProvince: receipt.warehouse.province, deliveryTerms: a.deliveryTerms, stageName: cert.stageName ?? a.stageName, receiptId: w.receiptId, auctionId: a.id, status: 'SOLD', paymentTerms: terms as any,
      },
    });
    // The bidder accepted the published terms by bidding; the auction owner by publishing them (or by choosing the offer).
    const bidderIsBuyer = w.bid.userId === w.buyerId;
    const offer = await tx.offer.create({
      data: {
        productId: product.id, buyerId: w.buyerId, offeredPrice: w.bid.price, quantity, status: 'ACCEPTED', message: `Auction ${a.auctionNumber}, bid ${w.bid.seq}`,
        rounds: { create: { roundNo: 1, proposerId: w.bid.userId, proposerRole: bidderIsBuyer ? 'BUYER' : 'SELLER', price: w.bid.price, quantity, paymentTerms: terms as any, status: 'ACCEPTED', respondedAt: now, respondedById: a.creatorId, termsAcceptedAt: w.bid.createdAt } },
      }, include: { rounds: true },
    });
    await tx.offer.update({ where: { id: offer.id }, data: { currentRoundId: offer.rounds[0].id } });
    const order = await tx.order.create({
      data: {
        offerId: offer.id, sellerId: w.sellerId, buyerId: w.buyerId, totalAmount: amount, platformFeePct: w.feePct, platformFee: fee, netSellerAmount: amount.sub(fee), status: 'CONFIRMED', unitPrice: w.bid.price, quantity, acceptedRoundId: offer.rounds[0].id,
        paymentTermsSnapshot: terms as any, termsAcceptedAt: w.bid.createdAt, termsAcceptedById: w.bid.userId, buyerConfirmedAt: now, sellerAcceptedAt: now, notes: `Auction award ${awardNumber}`, statusHistory: { create: { status: 'CONFIRMED', changedBy: w.actorId, note: `Awarded in auction ${a.auctionNumber}` } },
      },
    });
    await tx.order.update({ where: { id: order.id }, data: { orderNumber: formatDocumentNumber('ORD', order.orderSeq, order.createdAt) } });
    await tx.auctionAward.update({ where: { id: award.id }, data: { awardNumber, orderId: order.id } });
    await this.auctions.event(tx, a.id, 'AWARD', w.actorId, { isPublic: true, note: `Bidder ${w.bid.number}: ${w.quantity} ${a.unit} at PKR ${w.bid.price.toFixed(2)}`, data: { awardId: award.id, bidId: w.bid.id } });
  }

  private async tellClosed(a: Auction) {
    await this.notifications.notify(this.auctions.notice(a.creatorId, a, 'Choose from your offers', `${a.auctionNumber} has closed. Decide by ${pdfDate(a.decideBy!)}, or the offers lapse.`));
    await this.auctions.toParticipants(a, 'Auction closed', `${a.auctionNumber}: the buyer is comparing the offers. Your offer stays binding until ${pdfDate(a.decideBy!)}.`);
  }
  private async tellResult(a: Auction) {
    this.live.changed(a.id);
    const awards = await this.prisma.auctionAward.findMany({ where: { auctionId: a.id }, include: { participant: { select: { userId: true } } } });
    const winners = awards.map((w) => w.participant.userId);
    await this.notifications.notifyMany(awards.map((w) => this.auctions.notice(w.participant.userId, a, 'You won the auction', `${w.awardNumber}: ${w.quantity} ${a.unit} for PKR ${Number(w.amount).toLocaleString('en-US')}. The order is ready.`)));
    await this.auctions.toParticipants(a, 'Auction result', `${a.auctionNumber}: ${a.status === 'UNSUCCESSFUL' ? 'no award was made' : 'your bid was not successful'}.`, winners);
    await this.notifications.notify(this.auctions.notice(a.creatorId, a, 'Your auction has a result', `${a.auctionNumber}: ${a.status === 'UNSUCCESSFUL' ? a.outcomeNote : `${awards.length} award${awards.length === 1 ? '' : 's'} made`}`));
  }

  // ─── AWARDS ───────────────────────────────────────────────────────────────
  private async party(user: Actor, awardId: string) {
    const w = await this.prisma.auctionAward.findUnique({ where: { id: awardId }, include: { auction: true, order: { select: { id: true, orderNumber: true, status: true } } } });
    if (!w || (w.sellerId !== user.id && w.buyerId !== user.id && user.role !== 'ADMIN')) throw new NotFoundException('Award not found');
    return w;
  }

  async getAward(user: Actor, id: string) {
    const w = await this.party(user, id);
    const [cert, hold, cases, people, passes, delivered] = await Promise.all([
      this.prisma.lotCertificate.findUniqueOrThrow({ where: { id: w.certificateId } }), this.prisma.stockHold.aggregate({ where: { referenceType: 'auction_award', referenceId: id, status: 'ACTIVE' }, _sum: { quantityTons: true } }),
      this.prisma.qualityCase.findMany({ where: { awardId: id }, orderBy: { createdAt: 'desc' }, select: { id: true, caseNumber: true, status: true, decision: true, createdAt: true } }),
      this.prisma.user.findMany({ where: { id: { in: [w.sellerId, w.buyerId] } }, select: { id: true, profile: { select: { fullName: true, city: true } } } }),
      this.prisma.gateOutPass.findMany({ where: { auctionAwardId: id }, orderBy: { createdAt: 'desc' }, select: { id: true, passNumber: true, quantityTons: true, status: true } }),
      w.orderId ? this.prisma.orderStatusHistory.findFirst({ where: { orderId: w.orderId, status: 'DELIVERED' }, orderBy: { createdAt: 'desc' } }) : null,
    ]);
    const nameOf = (uid: string) => people.find((p) => p.id === uid)?.profile;
    const inspectBy = delivered ? new Date(delivered.createdAt.getTime() + w.auction.inspectionDays * DAY) : null;
    return {
      id: w.id, awardNumber: w.awardNumber, side: w.buyerId === user.id ? 'BUYER' : w.sellerId === user.id ? 'SELLER' : 'ADMIN', status: w.status, quantity: Number(w.quantity), quantityTons: Number(w.quantityTons), unit: w.auction.unit, price: Number(w.price), amount: Number(w.amount), reason: w.reason, createdAt: w.createdAt,
      auction: { id: w.auctionId, auctionNumber: w.auction.auctionNumber, title: w.auction.title, transportBy: w.auction.transportBy, deliveryTerms: w.auction.deliveryTerms, deliveryBy: w.auction.deliveryBy, paymentTermsText: describeTerms(w.auction.paymentTerms as any), tolerances: w.auction.tolerances as unknown as Tolerance[], inspectionDays: w.auction.inspectionDays },
      seller: { name: nameOf(w.sellerId)?.fullName ?? 'Seller', city: nameOf(w.sellerId)?.city }, buyer: { name: nameOf(w.buyerId)?.fullName ?? 'Buyer', city: nameOf(w.buyerId)?.city }, order: w.order, certificate: { ...this.certificates.shape(cert), receiptId: undefined },
      heldTons: Number(hold._sum.quantityTons ?? 0), gateOuts: passes, cases, problem: w.problemAt ? { note: w.problemNote, at: w.problemAt } : null, voidReason: w.voidReason, faultParty: w.faultParty,
      inspectBy, canInspect: w.buyerId === user.id && w.status === 'CONFIRMED' && w.order?.status === 'DELIVERED' && !!inspectBy && inspectBy > new Date() && !cases.some((c) => c.status !== 'CANCELLED'),
    };
  }

  /** The award confirmation both parties can keep: who, what, which certificate, what price and which published terms. */
  async contract(user: Actor, id: string) {
    const w = await this.party(user, id);
    const a = w.auction;
    const [people, cert, receipt] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: [w.sellerId, w.buyerId] } }, select: { id: true, profile: { select: { fullName: true, businessName: true, city: true } } } }), this.prisma.lotCertificate.findUniqueOrThrow({ where: { id: w.certificateId } }),
      this.prisma.warehouseReceipt.findUniqueOrThrow({ where: { id: w.receiptId }, include: { warehouse: { select: { name: true, city: true } } } }),
    ]);
    const who = (uid: string) => { const p = people.find((x) => x.id === uid)?.profile; return [p?.businessName || p?.fullName || 'User', p?.city ?? '']; };
    const limits = (a.tolerances as unknown as Tolerance[]).map((t) => `${t.name}: ${t.direction === 'SAME' ? 'must match' : `${t.limit}${t.unit ? ` ${t.unit}` : ''} ${t.direction === 'EITHER' ? 'either way' : t.direction.toLowerCase()}`}`);
    const pdf = await renderPdfDocument({
      documentTitle: 'AUCTION AWARD CONFIRMATION', documentNumber: w.awardNumber!, issuedAt: w.createdAt, statement: true, fromLines: who(w.sellerId), fromLabel: 'Seller', toLines: who(w.buyerId), toLabel: 'Buyer',
      meta: [
        ['Auction', `${a.auctionNumber}: ${a.title}`], ['Order', w.order?.orderNumber ?? ''], ['Status', w.status === 'VOIDED' ? `Cancelled: ${w.voidReason}` : 'Confirmed'], ['Goods', `${cert.variety}, warehouse receipt ${receipt.receiptNumber}, ${receipt.warehouse.name}, ${receipt.warehouse.city}`],
        ['Quality certificate', `${cert.certificateNumber} by ${cert.labName}`], ['Payment terms', describeTerms(a.paymentTerms as any)], ['Delivery by', pdfDate(a.deliveryBy)], ['Transport arranged by', a.transportBy === 'BUYER' ? 'Buyer' : 'Seller'], ...(a.deliveryTerms ? [['Delivery terms', a.deliveryTerms] as [string, string]] : []),
        ['Quality limits', limits.join('; ')], ['Inspection', `The buyer may order an independent inspection within ${a.inspectionDays} days of delivery`], ...(a.conditions ? [['Additional conditions', a.conditions] as [string, string]] : []), ['Auction rules', String((a.rules as any)?.text ?? '')],
      ],
      lineItems: [{ label: `${cert.variety} (${a.auctionNumber})`, quantity: `${w.quantity} ${a.unit}`, rate: Number(w.price), amount: Number(w.amount) }], totalLabel: 'Award value', totalAmount: Number(w.amount),
      footerNote: 'Payment is made directly between the buyer and the seller. AgriConnect does not collect or hold money.',
    });
    const key = `auction-awards/${w.id}-${w.status.toLowerCase()}.pdf`;
    await this.storage.putObject(key, pdf, 'application/pdf');
    return { url: await this.storage.getPresignedUrl(key, 300), fileName: `${w.awardNumber}.pdf` };
  }

  /** Either party reports non-payment, non-delivery or another problem. Only AgriConnect can then cancel the award. */
  async reportProblem(user: Actor, id: string, note: string) {
    const w = await this.party(user, id);
    if (user.role === 'ADMIN') throw new ForbiddenException('Only the buyer or the seller can report a problem.');
    if (w.status !== 'CONFIRMED' || !w.order || ['COMPLETED', 'CANCELLED'].includes(w.order.status)) throw new BadRequestException('This award is already finished.');
    await this.prisma.$transaction(async (tx) => {
      await tx.auctionAward.update({ where: { id }, data: { problemById: user.id, problemNote: note.trim(), problemAt: new Date() } });
      await this.auctions.event(tx, w.auctionId, 'PROBLEM_REPORTED', user.id, { note: note.trim(), data: { awardId: id } });
    });
    await this.auctions.toAdmins(w.auction, 'Problem with an auction award', `${w.awardNumber}: ${note.trim().slice(0, 200)}`);
    await this.notifications.notify(this.auctions.notice(user.id === w.sellerId ? w.buyerId : w.sellerId, w.auction, 'A problem was reported', `${w.awardNumber}: ${note.trim().slice(0, 200)}`));
    return this.getAward(user, id);
  }

  async voidByAdmin(admin: Actor, id: string, dto: VoidAwardDto) {
    const w = await this.party(admin, id);
    if (await this.prisma.qualityCase.count({ where: { awardId: id, status: { in: ['INSPECTION', 'DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW'] } } })) throw new BadRequestException('Decide the open quality case instead.');
    const done = await this.prisma.$transaction((tx) => voidAward(tx, id, { actorId: admin.id, reason: dto.reason.trim(), faultParty: dto.faultParty, forfeitDeposit: dto.forfeitDeposit }));
    if (!done) throw new BadRequestException('This award was already cancelled.');
    await recordAudit(this.prisma, admin.id, 'auction_award_voided', 'auction', w.auctionId, { awardId: id, ...dto });
    await this.notifications.notifyMany([w.sellerId, w.buyerId].map((uid) => this.auctions.notice(uid, w.auction, 'Auction award cancelled', `${w.awardNumber}: ${dto.reason.trim()}`)));
    this.live.changed(w.auctionId);
    await this.deposits.settle(w.auctionId);
    return this.auctions.adminDetail(w.auctionId);
  }
}
