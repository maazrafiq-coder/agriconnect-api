// What the normal order screens must respect when an order came from an auction. Plain functions, so OrdersService can use
// them without depending on the auctions module.
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;
export type FaultParty = 'BUYER' | 'SELLER' | 'NONE';
export const OPEN_CASE_STATUSES = ['INSPECTION', 'DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW'];

/** Refuses a status change that would break the auction's rules. Call inside the transaction that changes the order. */
export async function assertAuctionOrderMove(tx: any, orderId: string, to: string) {
  // The same row lock is taken when a quality case is opened, so completing and opening can never both succeed.
  await tx.$queryRaw`SELECT "id" FROM "auction_awards" WHERE "orderId" = ${orderId} FOR UPDATE`;
  const award = await tx.auctionAward.findUnique({ where: { orderId }, select: { id: true } });
  if (!award) return;
  if (to === 'CANCELLED') throw new BadRequestException('This order came from an auction, so it is binding. Report the problem from your auction award and AgriConnect will review it.');
  if (to === 'IN_TRANSIT') {
    const held = await tx.stockHold.count({ where: { status: 'ACTIVE', referenceType: 'auction_award', referenceId: award.id } });
    const pending = await tx.gateOutPass.count({ where: { auctionAwardId: award.id, status: 'PENDING' } });
    if (held || pending) throw new BadRequestException('The warehouse still holds these goods. Approve the gate-out request first.');
  }
  if (to === 'COMPLETED') {
    if (await tx.qualityCase.count({ where: { awardId: award.id, status: { in: OPEN_CASE_STATUSES } } })) throw new BadRequestException('A quality case is open on this order. It must be decided before the order can be completed.');
  }
}

/** The agreed price reduction from a decided quality case, or 0. */
export async function auctionAdjustment(tx: any, orderId: string): Promise<number> {
  const c = await tx.qualityCase.findFirst({ where: { award: { orderId }, status: 'RESOLVED', decision: 'ADJUST' }, orderBy: { decidedAt: 'desc' }, select: { adjustmentAmount: true } });
  return Number(c?.adjustmentAmount ?? 0);
}

/**
 * Cancels an award together with its order: frees goods still in the warehouse, voids unpaid invoices and marks the deposits.
 * Goods that already left are not put back on the receipt: a returned delivery needs a new warehouse receipt.
 */
export async function voidAward(tx: Tx, awardId: string, p: { actorId: string; reason: string; faultParty: FaultParty; forfeitDeposit?: boolean; orderHandled?: boolean }) {
  await tx.$queryRaw`SELECT "id" FROM "auction_awards" WHERE "id" = ${awardId} FOR UPDATE`;
  const award = await tx.auctionAward.findUniqueOrThrow({ where: { id: awardId }, include: { order: { select: { id: true, status: true } } } });
  if (award.status === 'VOIDED') return false;
  if (!p.orderHandled && award.order?.status === 'COMPLETED') throw new BadRequestException('The buyer already accepted these goods, so the award can no longer be cancelled.');
  const now = new Date();
  await tx.auctionAward.update({ where: { id: awardId }, data: { status: 'VOIDED', voidedAt: now, voidedById: p.actorId, voidReason: p.reason, faultParty: p.faultParty } });
  const passes = await tx.gateOutPass.findMany({ where: { auctionAwardId: awardId, status: 'PENDING' }, select: { id: true } });
  if (passes.length) await tx.gateOutPass.updateMany({ where: { id: { in: passes.map((x) => x.id) } }, data: { status: 'REJECTED', approvedAt: now, approvedById: p.actorId, approverRole: 'ADMIN', rejectionNote: 'The auction award was cancelled.' } });
  await tx.stockHold.updateMany({
    where: { status: 'ACTIVE', OR: [{ referenceType: 'auction_award', referenceId: awardId }, { referenceType: 'gate_out', referenceId: { in: passes.map((x) => x.id) } }] }, data: { status: 'RELEASED', closedAt: now, closedById: p.actorId },
  });
  if (award.order && !p.orderHandled && award.order.status !== 'CANCELLED') {
    await tx.order.update({ where: { id: award.order.id }, data: { status: 'CANCELLED', cancelledAt: now, cancelReason: p.reason } });
    await tx.orderStatusHistory.create({ data: { orderId: award.order.id, status: 'CANCELLED', changedBy: p.actorId, note: `Auction award cancelled: ${p.reason}` } });
    await tx.sellerInvoice.updateMany({ where: { orderId: award.order.id, status: { in: ['ISSUED', 'PAYMENT_SUBMITTED'] } }, data: { status: 'VOID', voidedAt: now, voidReason: 'Auction award cancelled' } });
  }
  const atFault = p.faultParty === 'BUYER' ? award.buyerId : p.faultParty === 'SELLER' ? award.sellerId : null;
  if (atFault) await tx.auctionDeposit.updateMany({ where: { auctionId: award.auctionId, userId: atFault, status: 'VERIFIED' }, data: { status: p.forfeitDeposit ? 'FORFEIT_DUE' : 'REFUND_DUE', statusNote: p.reason } });
  await tx.auctionEvent.create({ data: { auctionId: award.auctionId, type: 'AWARD_VOIDED', actorId: p.actorId, isPublic: true, note: `Award ${award.awardNumber} was cancelled.`, data: { reason: p.reason, faultParty: p.faultParty } } });
  await tx.auction.update({ where: { id: award.auctionId }, data: { version: { increment: 1 } } });
  return true;
}
