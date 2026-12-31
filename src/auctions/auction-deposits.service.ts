// Records of deposits paid to a partner bank. AgriConnect never receives, holds or sends this money: the payer pays the bank,
// and only that bank's staff can confirm the payment, the refund, the adjustment or a forfeiture that was decided.
//
//   REPORTED -> VERIFIED -> REFUND_DUE -> REFUNDED or ADJUSTED      REPORTED -> REJECTED (pay or report again)
//                      \-> FORFEIT_DUE (only by an AgriConnect decision) -> FORFEITED
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../common/storage/storage.service';
import { InstitutionsService } from '../institutions/institutions.service';
import { destination } from '../notifications/destinations';
import { recordAudit } from '../common/utils/audit.util';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { documentData, StoredFile } from '../common/utils/files.util';
import { AuctionConfigService } from './auction-config.service';
import { Actor, AuctionsService } from './auctions.service';
import { DepositOutcomeDto, ReportDepositDto, VerifyDepositDto } from './auctions.dto';

const DONE = ['AWARDED', 'PARTIALLY_AWARDED', 'UNSUCCESSFUL', 'CANCELLED'];

@Injectable()
export class AuctionDepositsService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService, private storage: StorageService, private institutions: InstitutionsService, private config: AuctionConfigService, private auctions: AuctionsService) {}

  /** Where to pay. Shown only to someone who has to pay. */
  async instructions(user: Actor, auctionId: string) {
    const { amount, bank, cfg } = await this.due(user, auctionId);
    return { amount, bankName: bank.name, instructions: cfg.depositInstructions };
  }

  private async due(user: Actor, auctionId: string) {
    const a = await this.prisma.auction.findUnique({ where: { id: auctionId } });
    const creator = a?.creatorId === user.id;
    const joined = a && !creator && (await this.prisma.auctionParticipant.findUnique({ where: { auctionId_userId: { auctionId, userId: user.id } } }));
    if (!a || (!creator && !joined)) throw new NotFoundException(a ? 'Accept the auction rules before you pay a deposit.' : 'Auction not found');
    const amount = Number((creator ? a.creatorDeposit : a.participantDeposit) ?? 0);
    if (!amount) throw new BadRequestException('This auction does not need a deposit from you.');
    if (!(creator ? ['SUBMITTED'] : ['SCHEDULED', 'LIVE']).includes(a.status)) throw new BadRequestException('Deposits can no longer be reported for this auction.');
    const cfg = await this.config.get();
    const bank = await this.config.depositBank(cfg);
    if (!bank) throw new BadRequestException('Deposits are not available right now. Contact AgriConnect.');
    return { a, amount, bank, cfg, role: creator ? 'CREATOR' : 'PARTICIPANT' };
  }

  async report(user: Actor, auctionId: string, dto: ReportDepositDto, file: StoredFile | undefined) {
    const doc = documentData(file);
    const { a, amount, bank, role } = await this.due(user, auctionId);
    const paidOn = new Date(dto.paidOn);
    if (paidOn.getTime() > Date.now()) throw new BadRequestException('The payment date cannot be in the future.');
    try {
      await this.prisma.$transaction(async (tx) => {
        const d = await tx.auctionDeposit.create({ data: { auctionId, userId: user.id, role, institutionId: bank.id, amount, paidOn, reference: dto.reference.trim(), proofKey: doc.s3Key, proofName: doc.fileName } });
        await tx.auctionDeposit.update({ where: { id: d.id }, data: { depositNumber: formatDocumentNumber('DEP', d.depositSeq, d.createdAt) } });
        await this.auctions.event(tx, auctionId, 'DEPOSIT_REPORTED', user.id, { data: { depositId: d.id } });
      });
    } catch (e: any) { throw e?.code === 'P2002' ? new ConflictException('You already reported a deposit for this auction.') : e; }
    const staff = await this.institutions.staffIds(bank.id);
    await this.notifications.notifyMany(staff.map((userId) => ({ userId, type: NotificationType.AUCTION_UPDATE, title: 'Auction deposit to verify', body: `${a.auctionNumber}: PKR ${amount.toLocaleString('en-US')}, reference ${dto.reference.trim()}.`, data: destination('/bank-portal', { tab: 'deposits' }) })));
    return this.auctions.detail(auctionId, user);
  }

  // ─── BANK ─────────────────────────────────────────────────────────────────
  async bankList(userId: string) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK' });
    const rows = await this.prisma.auctionDeposit.findMany({ where: { institutionId: m.institution.id }, orderBy: { createdAt: 'desc' }, take: 300, include: { auction: { select: { auctionNumber: true, title: true, status: true } } } });
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, profile: { select: { fullName: true } } } });
    return rows.map((d) => ({ id: d.id, depositNumber: d.depositNumber, auction: d.auction, payer: users.find((u) => u.id === d.userId)?.profile?.fullName ?? 'User', role: d.role, amount: Number(d.amount), paidOn: d.paidOn, reference: d.reference, status: d.status, statusNote: d.statusNote, outcomeReference: d.outcomeReference, createdAt: d.createdAt }));
  }
  private async forBank(userId: string, id: string) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK', roles: ['APPROVER', 'MANAGER'] });
    const d = await this.prisma.auctionDeposit.findUnique({ where: { id }, include: { auction: true } });
    if (!d || d.institutionId !== m.institution.id) throw new NotFoundException('Deposit not found');
    return d;
  }

  async verify(userId: string, id: string, dto: VerifyDepositDto) {
    const d = await this.forBank(userId, id);
    const note = dto.note?.trim();
    if (dto.action === 'REJECT' && (!note || note.length < 5)) throw new BadRequestException('Say why the payment was not found.');
    const status = dto.action === 'VERIFY' ? 'VERIFIED' : 'REJECTED';
    const r = await this.prisma.auctionDeposit.updateMany({ where: { id, status: 'REPORTED' }, data: { status, statusNote: note ?? null, verifiedAt: new Date(), verifiedById: userId } });
    if (!r.count) throw new ConflictException('This deposit was already checked.');
    await recordAudit(this.prisma, userId, `auction_deposit_${status.toLowerCase()}`, 'auction', d.auctionId, { depositId: id });
    await this.notifications.notify(this.auctions.notice(d.userId, d.auction, status === 'VERIFIED' ? 'Deposit confirmed' : 'Deposit not confirmed', `${d.depositNumber}: ${status === 'VERIFIED' ? 'the bank confirmed your payment.' : note}`));
    if (status === 'VERIFIED') await this.settle(d.auctionId); // the auction may have ended while the bank was checking
    return this.bankList(userId);
  }

  async outcome(userId: string, id: string, dto: DepositOutcomeDto) {
    const d = await this.forBank(userId, id);
    const from = dto.outcome === 'FORFEITED' ? 'FORFEIT_DUE' : 'REFUND_DUE';
    if (dto.outcome === 'ADJUSTED' && !(await this.prisma.auctionAward.count({ where: { auctionId: d.auctionId, buyerId: d.userId, status: 'CONFIRMED' } }))) throw new BadRequestException('Only a winning buyer\'s deposit can be used towards the price.');
    const r = await this.prisma.auctionDeposit.updateMany({ where: { id, status: from }, data: { status: dto.outcome, outcomeAt: new Date(), outcomeById: userId, outcomeReference: dto.reference.trim() } });
    if (!r.count) throw new BadRequestException(dto.outcome === 'FORFEITED' ? 'A deposit can only be forfeited after AgriConnect decides it.' : 'This deposit is not due for refund.');
    await recordAudit(this.prisma, userId, `auction_deposit_${dto.outcome.toLowerCase()}`, 'auction', d.auctionId, { depositId: id, reference: dto.reference.trim() });
    await this.notifications.notify(this.auctions.notice(d.userId, d.auction, dto.outcome === 'REFUNDED' ? 'Deposit refunded' : dto.outcome === 'ADJUSTED' ? 'Deposit used towards the price' : 'Deposit forfeited', `${d.depositNumber}: bank reference ${dto.reference.trim()}.`));
    return this.bankList(userId);
  }

  async proofUrl(user: Actor, id: string) {
    const d = await this.prisma.auctionDeposit.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Deposit not found');
    if (d.userId !== user.id && user.role !== 'ADMIN') {
      if (user.role !== 'BANK' || (await this.institutions.requireMember(user.id, { type: 'BANK' })).institution.id !== d.institutionId) throw new NotFoundException('Deposit not found');
    }
    return { url: await this.storage.getPresignedUrl(d.proofKey, 300), fileName: d.proofName };
  }

  // ─── WHEN A DEPOSIT GOES BACK ─────────────────────────────────────────────
  /** Marks deposits for refund once their owner has nothing left to fulfil. Safe to repeat. */
  async settle(auctionId: string) {
    const a = await this.prisma.auction.findUnique({ where: { id: auctionId }, include: { deposits: { where: { status: 'VERIFIED' } }, awards: { include: { order: { select: { status: true } } } } } });
    if (!a || !DONE.includes(a.status)) return 0;
    let n = 0;
    for (const d of a.deposits) {
      const open = a.awards.filter((w) => (w.sellerId === d.userId || w.buyerId === d.userId) && w.status === 'CONFIRMED' && w.order?.status !== 'COMPLETED');
      if (open.length) continue; // still has goods to deliver or pay for
      const r = await this.prisma.auctionDeposit.updateMany({ where: { id: d.id, status: 'VERIFIED' }, data: { status: 'REFUND_DUE' } });
      if (!r.count) continue;
      n++;
      const staff = await this.institutions.staffIds(d.institutionId, ['APPROVER', 'MANAGER']);
      await this.notifications.notifyMany([this.auctions.notice(d.userId, a, 'Your deposit is due back', `${d.depositNumber}: the bank has been asked to refund it.`), ...staff.map((userId) => ({ userId, type: NotificationType.AUCTION_UPDATE, title: 'Auction deposit to refund', body: `${d.depositNumber} on ${a.auctionNumber}.`, data: destination('/bank-portal', { tab: 'deposits' }) }))]);
    }
    return n;
  }
}
