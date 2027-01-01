// Joining an auction and placing bids. Every rule is decided here, under a lock on the auction row and with the database clock.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StockService, tons } from '../stock/stock.service';
import { UnitIndex } from '../catalog/unit-index';
import { recordAudit } from '../common/utils/audit.util';
import { LotCertificatesService } from './lot-certificates.service';
import { AuctionLiveService } from './auction-live.service';
import { Actor, AuctionsService, BUYER_ROLES, SELLER_ROLES } from './auctions.service';
import { PlaceBidDto } from './auctions.dto';
import { allocate, extendedClose, money, nextPrice, qty, Requirement, ResultRow, unmetRequirements } from './auction-rules.util';

// Bids wait in line for the auction row, so allow for a rush at the end.
const RUSH = { maxWait: 15_000, timeout: 20_000 };
const squash = (v?: string | null) => (v ?? '').replace(/[^0-9a-z]/gi, '').toUpperCase();

@Injectable()
export class AuctionBiddingService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService, private stock: StockService, private auctions: AuctionsService, private certificates: LotCertificatesService, private live: AuctionLiveService) {}

  private async identity(db: Prisma.TransactionClient, userIds: string[]) {
    const users = await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, phoneNumber: true, profile: { select: { cnicNumber: true, ntnNumber: true, bankAccountNo: true, iban: true } } } });
    return new Map(users.map((u) => [u.id, [['cnic', u.profile?.cnicNumber], ['ntn', u.profile?.ntnNumber], ['bank', u.profile?.bankAccountNo], ['iban', u.profile?.iban], ['phone', u.phoneNumber]].map(([k, v]) => [k, squash(v)] as const).filter(([, v]) => v.length >= 6).map(([k, v]) => `${k}:${v}`)]));
  }

  async join(user: Actor, auctionId: string) {
    await this.auctions.requireNotSuspended(user.id);
    const joined = await this.prisma.$transaction(async (tx) => {
      const { auction, now } = await this.auctions.lock(tx, auctionId);
      if (await tx.auctionParticipant.findUnique({ where: { auctionId_userId: { auctionId, userId: user.id } } })) return false;
      if (auction.creatorId === user.id) throw new ForbiddenException('You cannot bid in your own auction.');
      if (!(auction.type === 'SELLER' ? BUYER_ROLES : SELLER_ROLES).includes(user.role)) throw new ForbiddenException(auction.type === 'SELLER' ? 'Your account type cannot bid in auctions.' : 'Only farmers, traders, millers and exporters can offer goods here.');
      if (!['SCHEDULED', 'LIVE'].includes(auction.status) || auction.closesAt <= now) throw new BadRequestException('This auction is not open for new participants.');
      const people = await tx.auctionParticipant.findMany({ where: { auctionId }, select: { userId: true } });
      const ids = await this.identity(tx, [user.id, auction.creatorId, ...people.map((p) => p.userId)]);
      const own = new Set(ids.get(user.id) ?? []);
      for (const [other, keys] of ids) {
        if (other !== user.id && keys.some((k) => own.has(k))) throw new ForbiddenException(other === auction.creatorId ? 'Your account shares identity or bank details with the owner of this auction, so you cannot bid.' : 'Another account with the same identity or bank details already takes part in this auction.');
      }
      await tx.auctionParticipant.create({ data: { auctionId, userId: user.id, number: people.length + 1, rulesAcceptedAt: now } });
      await this.auctions.event(tx, auctionId, 'JOINED', user.id);
      await tx.auction.update({ where: { id: auctionId }, data: { version: { increment: 1 } } });
      return true;
    }, RUSH);
    if (joined) this.live.changed(auctionId);
    return this.auctions.detail(auctionId, user);
  }

  async place(user: Actor, auctionId: string, dto: PlaceBidDto, key?: string) {
    await this.auctions.requireNotSuspended(user.id);
    let result;
    try { result = await this.prisma.$transaction((tx) => this.placeLocked(tx, user, auctionId, dto, key), RUSH); } catch (e: any) {
      if (e?.code === 'P2028') throw new ServiceUnavailableException('Many bids are arriving right now and yours was not placed. Try again.');
      if (e?.code === 'P2002') throw new ConflictException('This bid was already sent. Refresh to see it.');
      throw e;
    }
    this.live.changed(auctionId);
    // After saving, and without holding the bidder up: messages are best effort.
    if (!result.replay) void this.tell(auctionId, user.id, result).catch(() => undefined);
    return { bid: { id: result.bid.id, seq: result.bid.seq, price: Number(result.bid.price), quantity: Number(result.bid.quantity), at: result.bid.createdAt }, extendedTo: result.extendedTo, auction: await this.auctions.detail(auctionId, user) };
  }

  private async placeLocked(tx: Prisma.TransactionClient, user: Actor, auctionId: string, dto: PlaceBidDto, key?: string) {
    const { auction: a, now } = await this.auctions.lock(tx, auctionId);
    const me = await tx.auctionParticipant.findUnique({ where: { auctionId_userId: { auctionId, userId: user.id } } });
    if (!me) throw new ForbiddenException(a.creatorId === user.id ? 'You cannot bid in your own auction.' : 'Accept the auction rules before you bid.');
    if (key) {
      const again = await tx.auctionBid.findUnique({ where: { participantId_clientRequestId: { participantId: me.id, clientRequestId: key } } });
      if (again) return { bid: again, extendedTo: null as Date | null, lost: [] as string[], replay: true, number: me.number };
    }
    if (me.blockedAt) throw new ForbiddenException(`You were removed from this auction: ${me.blockedReason}`);
    if (a.status === 'LIVE' ? a.closesAt <= now : ['CLOSED', 'AWARDED', 'PARTIALLY_AWARDED', 'UNSUCCESSFUL', 'CANCELLED'].includes(a.status)) throw new BadRequestException('This auction has closed. Your bid was not placed.');
    if (a.status !== 'LIVE') throw new BadRequestException('This auction has not started yet.');
    if (a.participantDeposit?.gt(0) && !(await tx.auctionDeposit.count({ where: { auctionId, userId: user.id, role: 'PARTICIPANT', status: 'VERIFIED' } }))) throw new ForbiddenException('The bank must confirm your deposit before you can bid.');

    const bids = await this.auctions.standing(tx, auctionId);
    const own = bids.find((b) => b.participantId === me.id);
    const price = money(dto.price);
    const quantity = a.allowPartial ? qty(dto.quantity ?? 0) : a.quantity;
    if (a.allowPartial) {
      if (quantity.lte(0)) throw new BadRequestException(`Enter the quantity you want in ${a.unit}.`);
      if (quantity.gt(a.quantity)) throw new BadRequestException(`Only ${a.quantity} ${a.unit} are in this auction.`);
      if (a.minBidQuantity && quantity.lt(a.minBidQuantity)) throw new BadRequestException(`The smallest quantity is ${a.minBidQuantity} ${a.unit}.`);
      if (own && quantity.lt(own.quantity)) throw new BadRequestException(`A new bid cannot lower your quantity. You already committed to ${own.quantity} ${a.unit}.`);
    } else if (dto.quantity != null && !qty(dto.quantity).eq(a.quantity)) throw new BadRequestException(`This auction is for the full quantity of ${a.quantity} ${a.unit}.`);

    const next = nextPrice(a, bids, own);
    const selling = a.type === 'SELLER';
    if (!next) throw new BadRequestException(selling ? 'The highest accepted price has been reached, so no further bids are possible.' : 'You have already reached the lowest price accepted.');
    if (selling ? price.lt(next) : price.gt(next)) throw new BadRequestException(selling ? `Your bid must be at least PKR ${next.toFixed(2)} per ${a.unit}.` : `Your offer must be PKR ${next.toFixed(2)} per ${a.unit} or less.`);
    if (a.limitPrice && (selling ? price.gt(a.limitPrice) : price.lt(a.limitPrice))) throw new BadRequestException(selling ? `The highest price accepted is PKR ${a.limitPrice.toFixed(2)}.` : `The lowest price accepted is PKR ${a.limitPrice.toFixed(2)}.`);

    let lot: { receiptId: string; certificateId: string } | null = null;
    let inTons = a.quantityTons;
    if (!quantity.eq(a.quantity)) {
      inTons = tons((await UnitIndex.load(tx)).toTons(Number(quantity), a.unit, a.category) ?? 0);
      if (inTons.lte(0)) throw new BadRequestException('This quantity is too small.');
    }
    if (!selling) lot = await this.offerLot(tx, user, a, dto.certificateId ?? own?.certificateId ?? undefined, inTons, me.id);

    const bid = await tx.auctionBid.create({
      data: { auctionId, participantId: me.id, seq: a.bidSeq + 1, price, quantity, quantityTons: inTons, acceptsPartial: a.allowPartial && !!dto.acceptsPartial, receiptId: lot?.receiptId, certificateId: lot?.certificateId, note: selling ? null : dto.note?.trim() || null, clientRequestId: key, createdAt: now },
    });
    const extendedTo = extendedClose(a, now);
    if (extendedTo) await this.auctions.event(tx, auctionId, 'EXTENDED', null, { isPublic: true, note: 'A bid arrived near the end, so the closing time moved.', data: { from: a.closesAt, to: extendedTo, bidSeq: bid.seq } });
    await tx.auction.update({ where: { id: auctionId }, data: { bidSeq: bid.seq, version: { increment: 1 }, ...(extendedTo && { closesAt: extendedTo, extensionCount: { increment: 1 } }) } });

    // Who was winning before and gets nothing now?
    const after = selling ? allocate([...bids.filter((b) => b.participantId !== me.id), bid], a.quantity) : [];
    const lost = selling ? allocate(bids, a.quantity).filter((w) => w.bid.participantId !== me.id && !after.some((x) => x.bid.participantId === w.bid.participantId)).map((w) => (w.bid as any).userId as string) : [];
    return { bid, extendedTo, lost, replay: false, number: me.number };
  }

  /** Procurement: checks the seller's certified lot against the buyer's requirements and reserves it for this offer. */
  private async offerLot(tx: Prisma.TransactionClient, user: Actor, a: any, certificateId: string | undefined, inTons: Prisma.Decimal, participantId: string) {
    const c = certificateId ? await tx.lotCertificate.findUnique({ where: { id: certificateId }, include: { receipt: { select: { ownerId: true } } } }) : null;
    if (!c || c.receipt.ownerId !== user.id) throw new BadRequestException('Choose the laboratory certificate for the goods you are offering.');
    if (c.cropId !== a.cropId) throw new BadRequestException('That certificate is for a different crop.');
    if (a.variety && c.variety.trim().toLowerCase() !== a.variety.trim().toLowerCase()) throw new BadRequestException(`The buyer needs ${a.variety}, but the certificate says ${c.variety}.`);
    const problem = await this.certificates.problem(tx, c.id, { receiptId: c.receiptId, tons: inTons, until: a.closesAt });
    if (problem) throw new BadRequestException(problem);
    const unmet = unmetRequirements(c.results as unknown as ResultRow[], a.requirements as Requirement[] | null);
    if (unmet.length) throw new BadRequestException(`These goods do not meet the buyer's requirements. ${unmet.join('. ')}.`);
    await this.stock.release(tx, 'auction_offer', participantId, user.id); // the previous offer's reservation is replaced
    await this.stock.holdForAuction(tx, { receiptId: c.receiptId, sellerId: user.id, tons: inTons, referenceType: 'auction_offer', referenceId: participantId });
    return { receiptId: c.receiptId, certificateId: c.id };
  }

  private async tell(auctionId: string, bidderId: string, r: { bid: any; extendedTo: Date | null; lost: string[]; number: number }) {
    const a = await this.prisma.auction.findUniqueOrThrow({ where: { id: auctionId } });
    const at = `PKR ${Number(r.bid.price).toLocaleString('en-US')} per ${a.unit}`;
    const slot = Math.floor(Date.now() / 600_000); // at most one message of each kind per person every ten minutes
    await this.auctions.once(`auction-bid:${a.id}:${slot}`, async () => [this.auctions.notice(a.creatorId, a, a.type === 'SELLER' ? 'New bids on your auction' : 'New offers in your auction', `${a.auctionNumber}: latest ${at}.`)]);
    for (const userId of r.lost) await this.auctions.once(`auction-outbid:${a.id}:${userId}:${slot}`, async () => [this.auctions.notice(userId, a, 'You have been outbid', `${a.auctionNumber}: ${a.title}. The leading price changed.`)]);
    if (r.extendedTo && a.extensionCount === 1) await this.auctions.toParticipants(a, 'Auction extended', `${a.auctionNumber}: a late bid moved the closing time.`, [bidderId]);
  }

  /** An administrator removes an obviously mistaken bid while the auction is still open. The record stays, with the reason. */
  async voidBid(adminId: string, auctionId: string, bidId: string, reason: string) {
    const bidder = await this.prisma.$transaction(async (tx) => {
      const { auction, now } = await this.auctions.lock(tx, auctionId);
      if (auction.status !== 'LIVE' || auction.closesAt <= now) throw new BadRequestException('A bid can only be removed while the auction is live.');
      const bid = await tx.auctionBid.findUnique({ where: { id: bidId }, include: { participant: true } });
      if (!bid || bid.auctionId !== auctionId) throw new NotFoundException('Bid not found');
      if (bid.voidedAt) throw new ConflictException('This bid was already removed.');
      await tx.auctionBid.update({ where: { id: bidId }, data: { voidedAt: now, voidedById: adminId, voidReason: reason.trim() } });
      if (auction.type === 'PROCUREMENT') await this.restoreOffer(tx, bid.participantId, bid.participant.userId);
      await this.auctions.event(tx, auctionId, 'BID_VOIDED', adminId, { isPublic: true, note: `Bid ${bid.seq} by Bidder ${bid.participant.number} was removed: ${reason.trim()}` });
      await tx.auction.update({ where: { id: auctionId }, data: { version: { increment: 1 } } });
      return bid.participant.userId;
    }, RUSH);
    await recordAudit(this.prisma, adminId, 'auction_bid_voided', 'auction', auctionId, { bidId, reason: reason.trim() });
    this.live.changed(auctionId);
    await this.notifications.notify(this.auctions.notice(bidder, { id: auctionId }, 'Your bid was removed', reason.trim()));
    return this.auctions.adminDetail(auctionId);
  }

  /** The reservation must match the offer that now stands: the previous one, or none. */
  private async restoreOffer(tx: Prisma.TransactionClient, participantId: string, userId: string) {
    await this.stock.release(tx, 'auction_offer', participantId);
    const previous = await tx.auctionBid.findFirst({ where: { participantId, voidedAt: null }, orderBy: { seq: 'desc' } });
    if (previous?.receiptId) await this.stock.holdForAuction(tx, { receiptId: previous.receiptId, sellerId: userId, tons: previous.quantityTons, referenceType: 'auction_offer', referenceId: participantId });
  }
}
