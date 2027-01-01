// The single source of truth for "how much of this warehouse receipt is free?".
//
//   balance   = everything received - everything released   (stock_movements, append-only)
//   available = balance - active holds                      (stock_holds)
//
// Every change goes through lock() first, so a loan application and a gate-out on the same receipt
// queue behind each other instead of both succeeding. Old bank liens (bank_liens) hold the whole receipt.
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { LienStatus, Prisma, StockHoldKind } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UnitIndex } from '../catalog/unit-index';

type Tx = Prisma.TransactionClient;
const D = Prisma.Decimal;
export const tons = (n: number | string | Prisma.Decimal) => new D(n).toDecimalPlaces(3);
export const LIVE_LIEN_STATUSES: LienStatus[] = [LienStatus.PENDING, LienStatus.ACTIVE];
// A listing in one of these states can lead to a sale. A PAUSED one cannot, and reactivating it is checked again.
const LIVE_LISTING = ['PENDING_REVIEW', 'ACTIVE', 'UNDER_OFFER'];
// Sold, but the goods are still in the warehouse. Once on the way they have left and the movement record counts them.
const AWAITING_PICKUP = ['PENDING', 'CONFIRMED'];
const OPEN_ORDER = ['PENDING', 'CONFIRMED', 'IN_TRANSIT', 'DELIVERED', 'DISPUTED'];

export interface StockPosition {
  receiptId: string;
  received: Prisma.Decimal;
  balance: Prisma.Decimal;   // physically in the warehouse
  held: Prisma.Decimal;
  available: Prisma.Decimal; // never negative
  legacyLien: boolean;
  consistent: boolean;       // false = more was released than received; needs a person to look at it
}

/** Locks the receipt behind a listing and refuses when its goods are pledged to a bank. */
export async function assertNotPledged(tx: Tx, receiptId: string | null | undefined) {
  if (!receiptId) return;
  await tx.$queryRaw`SELECT "id" FROM "warehouse_receipts" WHERE "id" = ${receiptId} FOR UPDATE`;
  const [pledges, lien] = await Promise.all([
    tx.stockHold.count({ where: { receiptId, kind: 'LOAN_PLEDGE', status: 'ACTIVE' } }),
    tx.bankLien.findUnique({ where: { receiptId }, select: { status: true } }),
  ]);
  if (pledges || (lien && LIVE_LIEN_STATUSES.includes(lien.status))) {
    throw new BadRequestException('These goods are pledged to a bank and cannot be offered for sale until the bank releases them.');
  }
}

@Injectable()
export class StockService {
  constructor(private prisma: PrismaService) {}

  /** Locks the receipt until the transaction ends, then returns its position. */
  async lock(tx: Tx, receiptId: string): Promise<StockPosition> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "warehouse_receipts" WHERE "id" = ${receiptId} FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Receipt not found');
    return this.position(tx, receiptId);
  }

  async position(db: Tx | PrismaService, receiptId: string): Promise<StockPosition> {
    const [receipt, moves, holds, lien, late] = await Promise.all([
      db.warehouseReceipt.findUnique({ where: { id: receiptId }, select: { quantityTons: true } }),
      db.stockMovement.groupBy({ by: ['kind'], where: { receiptId }, _sum: { quantityTons: true } }),
      db.stockHold.aggregate({ where: { receiptId, status: 'ACTIVE' }, _sum: { quantityTons: true } }),
      db.bankLien.findUnique({ where: { receiptId }, select: { status: true } }),
      // Releases approved by an older server during a deployment or rollback have no movement: the goods still left.
      db.$queryRaw<{ tons: number | null }[]>`
        SELECT SUM(p."quantityTons"::numeric)::float AS "tons" FROM "gate_out_passes" p JOIN "warehouse_receipts" r ON r."bookingId" = p."bookingId"
        WHERE r."id" = ${receiptId} AND p."status" = 'APPROVED'
          AND NOT EXISTS (SELECT 1 FROM "stock_movements" m WHERE m."kind" = 'RELEASED' AND m."referenceType" = 'gate_out' AND m."referenceId" = p."id")`,
    ]);
    if (!receipt) throw new NotFoundException('Receipt not found');
    const opening = moves.find((m) => m.kind === 'RECEIVED')?._sum.quantityTons;
    // A receipt issued by an older server during a deployment has no opening entry yet: use its own quantity.
    const received = opening ?? tons(receipt.quantityTons);
    const balance = moves.filter((m) => m.kind !== 'RECEIVED').reduce((t, m) => t.add(m._sum.quantityTons ?? 0), new D(received)).sub(tons(late[0]?.tons ?? 0));
    const held = new D(holds._sum.quantityTons ?? 0);
    const legacyLien = !!lien && LIVE_LIEN_STATUSES.includes(lien.status);
    const free = legacyLien ? new D(0) : balance.sub(held);
    return { receiptId, received: new D(received), balance, held, available: D.max(free, 0), legacyLien, consistent: balance.gte(0) };
  }

  /** Call only after lock() in the same transaction. */
  async recordReceived(tx: Tx, receiptId: string, quantity: number, actorId: string) {
    return tx.stockMovement.create({
      data: { receiptId, kind: 'RECEIVED', quantityTons: tons(quantity), referenceType: 'receipt', referenceId: receiptId, createdById: actorId },
    });
  }

  async hold(tx: Tx, p: { receiptId: string; kind: StockHoldKind; quantity: Prisma.Decimal | number; referenceType: string; referenceId: string; actorId?: string }) {
    const quantity = tons(p.quantity);
    if (quantity.lte(0)) throw new BadRequestException('Quantity must be greater than zero.');
    const pos = await this.lock(tx, p.receiptId);
    if (!pos.consistent) throw new BadRequestException('The stock records for this receipt do not add up. AgriConnect must review them before the goods can be released or pledged.');
    if (quantity.gt(pos.available)) {
      throw new BadRequestException(`Only ${pos.available.toString()} tons are free on this receipt (${pos.balance.toString()} tons stored, the rest is on hold).`);
    }
    return tx.stockHold.create({
      data: { receiptId: p.receiptId, kind: p.kind, quantityTons: quantity, referenceType: p.referenceType, referenceId: p.referenceId, createdById: p.actorId },
    });
  }

  /** Frees a hold. Returns false when it was already closed. */
  async release(tx: Tx, referenceType: string, referenceId: string, actorId?: string | null) {
    const r = await tx.stockHold.updateMany({
      where: { referenceType, referenceId, status: 'ACTIVE' }, data: { status: 'RELEASED', closedAt: new Date(), closedById: actorId ?? null },
    });
    return r.count > 0;
  }

  /** Turns a hold into goods that have left: closes it and writes the outgoing movement. */
  async consume(tx: Tx, referenceType: string, referenceId: string, actorId: string) {
    const hold = await tx.stockHold.findFirst({ where: { referenceType, referenceId, status: 'ACTIVE' } });
    if (!hold) throw new BadRequestException('These goods are no longer reserved for this release. Refresh and try again.');
    await tx.stockHold.update({ where: { id: hold.id }, data: { status: 'CONSUMED', closedAt: new Date(), closedById: actorId } });
    await tx.stockMovement.create({
      data: { receiptId: hold.receiptId, kind: 'RELEASED', quantityTons: hold.quantityTons.neg(), referenceType, referenceId, createdById: actorId },
    });
    return hold;
  }

  /** Listings and open orders created from this receipt. Pledged goods must not be on sale. */
  async liveSales(db: Tx | PrismaService, receiptId: string) {
    const listings = await db.product.count({ where: { receiptId, status: { in: LIVE_LISTING as any } } });
    const orders = await db.order.count({ where: { status: { in: OPEN_ORDER as any }, offer: { product: { receiptId } } } });
    return { listings, orders };
  }

  /** A seller may only link a listing to their own free stock, for no more than is free. Locks the receipt. */
  async assertListable(tx: Tx, p: { receiptId: string; sellerId: string; quantity: number; unit: string; category: string; productId?: string }) {
    const index = await UnitIndex.load(tx as any);
    const inTons = index.toTons(p.quantity, p.unit, p.category);
    if (inTons == null) throw new BadRequestException(`"${p.unit}" cannot be converted to tons, so it cannot be checked against a warehouse receipt.`);
    await this.assertUnpromised(tx, index, p, tons(inTons));
  }

  /** Reserves a seller's own goods for an auction. The same goods can then not be listed, pledged or released. */
  async holdForAuction(tx: Tx, p: { receiptId: string; sellerId: string; tons: Prisma.Decimal; referenceType: string; referenceId: string }) {
    await this.assertUnpromised(tx, await UnitIndex.load(tx as any), p, tons(p.tons));
    return this.hold(tx, { receiptId: p.receiptId, kind: 'AUCTION', quantity: p.tons, referenceType: p.referenceType, referenceId: p.referenceId, actorId: p.sellerId });
  }

  /** Moves part or all of one hold to another reference on the same receipt, without the goods being free in between. */
  async moveHold(tx: Tx, from: { type: string; id: string }, to: { type: string; id: string; kind: StockHoldKind }, quantity: Prisma.Decimal | number, actorId?: string | null) {
    const wanted = tons(quantity);
    const find = (r: { type: string; id: string }) => tx.stockHold.findFirst({ where: { referenceType: r.type, referenceId: r.id, status: 'ACTIVE' } });
    const first = await find(from);
    if (!first) throw new BadRequestException('These goods are no longer reserved. Refresh and try again.');
    await this.lock(tx, first.receiptId);
    const [source, target] = await Promise.all([find(from), find(to)]);
    if (!source || wanted.lte(0) || wanted.gt(source.quantityTons)) throw new BadRequestException(`Only ${source?.quantityTons ?? 0} tons are reserved here.`);
    const close = (id: string) => tx.stockHold.update({ where: { id }, data: { status: 'RELEASED', closedAt: new Date(), closedById: actorId ?? null } });
    const open = (kind: StockHoldKind, r: { type: string; id: string }, q: Prisma.Decimal) => tx.stockHold.create({ data: { receiptId: source.receiptId, kind, quantityTons: q, referenceType: r.type, referenceId: r.id, createdById: actorId ?? undefined } });
    await close(source.id);
    if (target) await close(target.id);
    const rest = source.quantityTons.sub(wanted);
    if (rest.gt(0)) await open(source.kind, from, rest);
    return open(to.kind, to, wanted.add(target?.quantityTons ?? 0));
  }

  private async assertUnpromised(tx: Tx, index: UnitIndex, p: { receiptId: string; sellerId: string; productId?: string }, inTons: Prisma.Decimal) {
    const receipt = await tx.warehouseReceipt.findUnique({ where: { id: p.receiptId }, select: { ownerId: true, status: true } });
    if (!receipt || receipt.ownerId !== p.sellerId) throw new BadRequestException('Choose one of your own warehouse receipts.');
    await assertNotPledged(tx, p.receiptId);
    const pos = await this.position(tx, p.receiptId);
    if (receipt.status !== 'ACTIVE') throw new BadRequestException('This receipt is no longer active, so its goods cannot be listed.');
    // Goods already on sale in another listing, or sold and waiting for pickup, cannot be offered again.
    // Goods sold by auction are not counted here: they keep their own hold until they leave the warehouse.
    const [listings, orders] = await Promise.all([
      tx.product.findMany({ where: { receiptId: p.receiptId, status: { in: LIVE_LISTING as any }, ...(p.productId ? { id: { not: p.productId } } : {}) }, select: { quantity: true, unit: true, category: true } }),
      tx.order.findMany({ where: { status: { in: AWAITING_PICKUP as any }, offer: { product: { receiptId: p.receiptId, auctionId: null } } }, select: { quantity: true, offer: { select: { product: { select: { unit: true, category: true } } } } } }),
    ]);
    const promised = [...listings, ...orders.map((o) => ({ quantity: o.quantity ?? 0, ...o.offer.product }))]
      .reduce((s, x) => s.add(tons(index.toTons(x.quantity, x.unit, x.category) ?? 0)), new D(0));
    const free = D.max(pos.available.sub(promised), 0);
    if (inTons.gt(free)) {
      throw new BadRequestException(`Only ${free.toString()} tons are free on this receipt.${promised.gt(0) ? ` Another ${promised.toString()} tons are already listed or sold.` : ''}`);
    }
  }

  /** Receipts whose records need a person to look at them. */
  async inconsistencies() {
    return this.prisma.$queryRaw<any[]>`
      SELECT r."id", r."receiptNumber", r."commodity", r."status"::text AS "status", w."name" AS "warehouse",
             m."received"::float AS "receivedTons", m."balance"::float AS "balanceTons", COALESCE(h."held", 0)::float AS "heldTons",
             CASE WHEN l."receiptId" IS NOT NULL THEN 'A release is missing from the stock record'
                  WHEN m."balance" < 0 THEN 'More was released than received'
                  WHEN COALESCE(h."held", 0) > m."balance" THEN 'More is on hold than is stored'
                  ELSE 'Closed with stock still recorded' END AS "problem"
      FROM "warehouse_receipts" r
      JOIN "warehouse_profiles" w ON w."id" = r."warehouseId"
      JOIN (SELECT "receiptId", SUM("quantityTons") AS "balance", SUM("quantityTons") FILTER (WHERE "kind" = 'RECEIVED') AS "received" FROM "stock_movements" GROUP BY 1) m ON m."receiptId" = r."id"
      LEFT JOIN (SELECT "receiptId", SUM("quantityTons") AS "held" FROM "stock_holds" WHERE "status" = 'ACTIVE' GROUP BY 1) h ON h."receiptId" = r."id"
      LEFT JOIN (SELECT DISTINCT x."id" AS "receiptId" FROM "gate_out_passes" p JOIN "warehouse_receipts" x ON x."bookingId" = p."bookingId"
                 WHERE p."status" = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM "stock_movements" s WHERE s."kind" = 'RELEASED' AND s."referenceType" = 'gate_out' AND s."referenceId" = p."id")) l ON l."receiptId" = r."id"
      WHERE l."receiptId" IS NOT NULL OR m."balance" < 0 OR COALESCE(h."held", 0) > m."balance" OR (r."status" = 'RELEASED' AND m."balance" > 0)
      ORDER BY r."createdAt" DESC LIMIT 200`;
  }
}
