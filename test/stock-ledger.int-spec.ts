/** Stock ledger rules against a real PostgreSQL: nothing can be released, pledged or listed twice. */
import { PrismaClient } from '@prisma/client';
import { ProductsService } from '../src/products/products.service';
import { buildServices, connect, describeDb, makeUser, makeWarehouse } from './helpers/integration';

describeDb('Stock ledger (real database)', () => {
  let prisma: PrismaClient; let svc: ReturnType<typeof buildServices>;
  let admin: any, operator: any, owner: any, other: any, wh: any;

  beforeAll(async () => {
    prisma = await connect(); svc = buildServices(prisma);
    [admin, operator, owner, other] = await Promise.all([makeUser(prisma, 'ADMIN'), makeUser(prisma, 'WAREHOUSE'), makeUser(prisma, 'FARMER'), makeUser(prisma, 'FARMER')]);
    wh = await makeWarehouse(prisma, operator.id);
    await svc.settings.setCommodityPrice('Rice', 100000, admin.id);
    await svc.settings.setEloanEnabled(false, admin.id);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function stored(tons: number, booked = tons) {
    const { booking } = (await svc.warehouse.bookStorage(owner.id, { warehouseId: wh.id, commodity: 'Rice', quantityTons: booked, entryDate: new Date().toISOString(), durationDays: 60 } as any)) as any;
    await svc.warehouse.acceptBooking(operator.id, booking.id);
    const receipt: any = await svc.warehouse.issueReceipt(operator.id, booking.id, {}, tons);
    return { bookingId: booking.id as string, receipt };
  }
  const lien = (receiptId: string, loanAmount = 100000) => svc.warehouse.applyLien(owner.id, { receiptId, bankName: 'Test Bank', loanPurpose: 'x', loanAmount, interestRate: 1, tenureMonths: 3 } as any);
  const available = async (id: string) => +(await svc.stock.position(prisma, id)).available;

  it.each([0, -5, NaN, 'abc', undefined, 100001])('refuses to issue a receipt for %p tons', async (qty) => {
    const { booking } = (await svc.warehouse.bookStorage(owner.id, { warehouseId: wh.id, commodity: 'Rice', quantityTons: 1, entryDate: new Date().toISOString(), durationDays: 30 } as any)) as any;
    await svc.warehouse.acceptBooking(operator.id, booking.id);
    await expect(svc.warehouse.issueReceipt(operator.id, booking.id, {}, qty as any)).rejects.toThrow(/weighed quantity/);
    expect(await prisma.warehouseReceipt.count({ where: { bookingId: booking.id } })).toBe(0);
  });

  it('defaults to what was weighed (not booked) and never releases more than is stored', async () => {
    const { bookingId, receipt } = await stored(8, 10);
    await expect(svc.warehouse.requestGateOut(operator.id, bookingId, 9)).rejects.toThrow(/Only 8 tons/);
    await expect(svc.warehouse.requestGateOut(operator.id, bookingId, -1)).rejects.toThrow(/greater than zero/);
    const first: any = await svc.warehouse.requestGateOut(operator.id, bookingId, 5);
    expect(await available(receipt.id)).toBe(3);
    await svc.warehouse.approveGateOut(owner.id, 'FARMER', first.id);
    await expect(svc.warehouse.completeBooking(operator.id, bookingId)).rejects.toThrow(/3 tons are still in storage/);
    await expect(svc.warehouse.requestGateOut(operator.id, bookingId, 5)).rejects.toThrow(/Only 3 tons/);
    const rest: any = await svc.warehouse.requestGateOut(operator.id, bookingId);
    expect(rest.quantityTons).toBe(3);
    await svc.warehouse.approveGateOut(owner.id, 'FARMER', rest.id);
    await svc.warehouse.completeBooking(operator.id, bookingId);
    expect((await prisma.warehouseReceipt.findUnique({ where: { id: receipt.id } }))?.status).toBe('RELEASED');
  });

  it('a rejected request frees the goods; simultaneous requests and approvals succeed once', async () => {
    const { bookingId, receipt } = await stored(10);
    const asked = await Promise.allSettled([1, 2].map(() => svc.warehouse.requestGateOut(operator.id, bookingId)));
    expect(asked.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const pass: any = (asked.find((r) => r.status === 'fulfilled') as any).value;
    await svc.warehouse.rejectGateOut(owner.id, 'FARMER', pass.id);
    expect(await available(receipt.id)).toBe(10);
    const again: any = await svc.warehouse.requestGateOut(operator.id, bookingId, 4);
    const done = await Promise.allSettled([1, 2].map(() => svc.warehouse.approveGateOut(owner.id, 'FARMER', again.id)));
    expect(done.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(+(await svc.stock.position(prisma, receipt.id)).balance).toBe(6);
  });

  it('goods that left, or are leaving, cannot be used for a loan', async () => {
    const { bookingId, receipt } = await stored(10);
    const pass: any = await svc.warehouse.requestGateOut(operator.id, bookingId, 4);
    await expect(lien(receipt.id)).rejects.toThrow(/released or are waiting/);
    await svc.warehouse.approveGateOut(owner.id, 'FARMER', pass.id);
    await expect(lien(receipt.id)).rejects.toThrow(/released or are waiting/);
    expect((await prisma.warehouseReceipt.findUnique({ where: { id: receipt.id } }))?.status).toBe('ACTIVE');
  });

  it('a loan application and a gate-out at the same moment: exactly one succeeds', async () => {
    for (let i = 0; i < 5; i++) {
      const { bookingId, receipt } = await stored(10);
      const r = await Promise.allSettled([lien(receipt.id), svc.warehouse.requestGateOut(operator.id, bookingId)]);
      expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    }
  });

  it('the warehouse can report a clearance but not record it; the previous application stays in the audit log', async () => {
    const { bookingId, receipt } = await stored(10);
    const a: any = await lien(receipt.id);
    await svc.warehouse.confirmLien(a.lien.id, admin.id, { loanRefNo: 'T-1' } as any);
    expect(await svc.warehouse.releaseLien(a.lien.id, operator.id, 'WAREHOUSE', 'LETTER-1')).toMatchObject({ pendingReview: true });
    await expect(svc.warehouse.requestGateOut(operator.id, bookingId)).rejects.toThrow(/lien/i);
    await svc.warehouse.releaseLien(a.lien.id, admin.id, 'ADMIN', 'LETTER-1');
    expect(await prisma.auditLog.count({ where: { entityId: a.lien.id, action: 'lien_cleared' } })).toBe(1);
    await lien(receipt.id, 50000);
    const kept: any = await prisma.auditLog.findFirst({ where: { entityId: a.lien.id, action: 'lien_replaced' } });
    expect(kept.details).toMatchObject({ loanRefNo: 'T-1', loanAmount: '100000' });
  });

  it('eLoan on: the older loan form takes no new applications', async () => {
    const { receipt } = await stored(10);
    await svc.settings.setEloanEnabled(true, admin.id);
    try { await expect(lien(receipt.id)).rejects.toThrow(/eLoan/); } finally { await svc.settings.setEloanEnabled(false, admin.id); }
  });

  it('stock movements cannot be edited or deleted', async () => {
    const { receipt } = await stored(1);
    const m = await prisma.stockMovement.findFirstOrThrow({ where: { receiptId: receipt.id } });
    await expect(prisma.stockMovement.update({ where: { id: m.id }, data: { quantityTons: 99 } })).rejects.toThrow(/permanent/);
    await expect(prisma.stockMovement.delete({ where: { id: m.id } })).rejects.toThrow(/permanent/);
  });

  it('counts a release approved by an older server, which leaves no stock movement', async () => {
    const { bookingId, receipt } = await stored(10);
    await prisma.gateOutPass.create({ data: { bookingId, warehouseId: wh.id, depositorId: owner.id, requestedById: operator.id, quantityTons: 4, status: 'APPROVED', approvedById: owner.id, approvedAt: new Date() } });
    const pos = await svc.stock.position(prisma, receipt.id);
    expect([+pos.balance, +pos.available]).toEqual([6, 6]);
    await expect(svc.warehouse.requestGateOut(operator.id, bookingId, 7)).rejects.toThrow(/Only 6 tons/);
    expect(await svc.stock.inconsistencies()).toContainEqual(expect.objectContaining({ id: receipt.id, problem: 'A release is missing from the stock record' }));
    // A request the older server raised, approved here, needs all the goods that are left.
    const old = await prisma.gateOutPass.create({ data: { bookingId, warehouseId: wh.id, depositorId: owner.id, requestedById: operator.id, quantityTons: 6, status: 'PENDING' } });
    await svc.warehouse.approveGateOut(owner.id, 'FARMER', old.id);
    expect(+(await svc.stock.position(prisma, receipt.id)).balance).toBe(0);
    await expect(svc.warehouse.approveGateOut(owner.id, 'FARMER', old.id)).rejects.toThrow(/pending|already|decided/i);
    // A normal release is recorded once and is not reported.
    const normal = await stored(5); const pass: any = await svc.warehouse.requestGateOut(operator.id, normal.bookingId, 2);
    await svc.warehouse.approveGateOut(owner.id, 'FARMER', pass.id);
    expect(await available(normal.receipt.id)).toBe(3);
    expect((await svc.stock.inconsistencies()).map((x: any) => x.id)).not.toContain(normal.receipt.id);
  });

  describe('listings taken from a receipt', () => {
    let products: ProductsService;
    const dto = (receiptId: string, quantity = 5) => ({ category: 'it-stock', name: 'Paddy', quantity, unit: 'Tons', askingPrice: 1, minOrderQty: 1, locationCity: 'Lahore', locationProvince: 'Punjab', receiptId }) as any;
    beforeAll(async () => {
      products = new ProductsService(prisma as any, { isBucketKey: () => false } as any, svc.notifications, svc.stock);
      await prisma.category.upsert({ where: { slug: 'it-stock' }, create: { slug: 'it-stock', name: 'IT stock' } as any, update: {} });
      if (!(await prisma.unit.findFirst({ where: { name: 'Tons', categoryId: null } }))) {
        await prisma.unit.create({ data: { name: 'Tons', dimension: 'WEIGHT', factorToBase: 1000 } });
      } else await prisma.unit.updateMany({ where: { name: 'Tons', categoryId: null }, data: { dimension: 'WEIGHT', factorToBase: 1000 } });
    });

    it('only the owner, and only up to the free quantity', async () => {
      const { receipt } = await stored(10);
      await expect(products.create(other.id, dto(receipt.id))).rejects.toThrow(/own warehouse receipts/);
      await expect(products.create(owner.id, dto(receipt.id, 11))).rejects.toThrow(/Only 10 tons/);
      expect((await products.create(owner.id, dto(receipt.id))).status).toBe('PENDING_REVIEW');
    });

    it('two listings cannot offer the same goods, even at the same moment or after a pause', async () => {
      const { receipt } = await stored(10);
      const both = await Promise.allSettled([products.create(owner.id, dto(receipt.id, 6)), products.create(owner.id, dto(receipt.id, 6))]);
      expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const first: any = (both.find((r) => r.status === 'fulfilled') as any).value;
      await expect(products.create(owner.id, dto(receipt.id, 5))).rejects.toThrow(/Only 4 tons are free.*6 tons are already listed or sold/);
      await products.adminApprove(first.id, admin.id); // its own quantity does not count against it
      await products.changeStatus(first.id, owner.id, 'PAUSED' as any);
      await products.create(owner.id, dto(receipt.id, 10));
      await expect(products.changeStatus(first.id, owner.id, 'ACTIVE' as any)).rejects.toThrow(/Only 0 tons are free/);
    });

    it('listed goods cannot be pledged, and pledged goods cannot go on sale', async () => {
      const { receipt } = await stored(10);
      const p: any = await products.create(owner.id, dto(receipt.id));
      await expect(lien(receipt.id)).rejects.toThrow(/listed for sale/);
      await products.adminApprove(p.id, admin.id);
      await products.changeStatus(p.id, owner.id, 'PAUSED' as any);
      await lien(receipt.id);
      await expect(products.changeStatus(p.id, owner.id, 'ACTIVE' as any)).rejects.toThrow(/pledged/);
      await expect(products.adminRestore(p.id, admin.id)).rejects.toThrow(/pledged/);
      await expect(products.create(owner.id, dto(receipt.id))).rejects.toThrow(/pledged/);
    });
  });
});
