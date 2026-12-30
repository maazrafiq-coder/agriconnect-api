/** Laboratory quotation history against a REAL Postgres (see test/transport.int-spec.ts for how to run). */
import { PrismaClient } from '@prisma/client';
import { TestingQuoteService } from '../src/testing/testing-quote.service';
import { TestingService } from '../src/testing/testing.service';
import { buildServices, connect, describeDb, makeUser, uniq } from './helpers/integration';

describeDb('Laboratory quotation revisions (real database)', () => {
  let prisma: PrismaClient; let quotes: TestingQuoteService; let testing: TestingService;
  let buyerId: string; let labId: string;

  beforeAll(async () => {
    prisma = await connect();
    const { notifications } = buildServices(prisma);
    quotes = new TestingQuoteService(prisma as any, notifications);
    testing = new TestingService(prisma as any, notifications, {} as any);
    buyerId = (await makeUser(prisma, 'BUYER')).id;
    labId = (await makeUser(prisma, 'TESTING_AGENCY')).id;
    await prisma.testingAgencyProfile.create({ data: { userId: labId, name: 'IT Lab', city: 'Lahore', province: 'Punjab', services: ['Moisture'], basePrice: 1000, turnaroundHours: 48 } as any });
  });
  afterAll(async () => { await prisma.$disconnect(); });

  const request = async () => (await prisma.testingRequest.create({
    data: { requestNumber: `IT-${uniq()}`, requesterId: buyerId, agencyId: labId, servicesRequested: ['Moisture'], requestedMetrics: [{ id: 'Moisture', name: 'Moisture', unit: '%' }], fee: 0, status: 'REQUESTED' } as any,
  })).id;
  const send = (id: string, price: number, extra: any = {}) => quotes.send(labId, id, { lines: [{ metricId: 'Moisture', price }], ...extra } as any) as Promise<any>;

  it('keeps every version with its own rates and charges after a revision is approved', async () => {
    const id = await request();
    const v1 = await send(id, 1500, { otherCharges: 250.5, otherChargesLabel: 'Travel' });
    await quotes.reject(buyerId, id, { quoteId: v1.quotes[0].id, reason: 'Too expensive' });
    const v2 = await send(id, 1200, { revisionReason: 'Discount agreed' });
    await expect(quotes.approve(buyerId, id, { quoteId: v1.quotes[0].id })).rejects.toThrow(/newer quotation/);
    await quotes.approve(buyerId, id, { quoteId: v2.quotes[0].id });

    const rows = await prisma.testingQuote.findMany({ where: { requestId: id }, orderBy: { version: 'asc' } });
    expect(rows.map((q) => [q.version, q.status, Number(q.total), q.revisionReason])).toEqual([[1, 'REJECTED', 1750.5, null], [2, 'APPROVED', 1200, 'Discount agreed']]);
    expect(rows[0].lines).toEqual([{ metricId: 'Moisture', name: 'Moisture', unit: '%', price: 1500 }]);
    expect(Number((await prisma.testingRequest.findUnique({ where: { id } }))!.fee)).toBe(1200);

    const portal: any = await testing.getMyAgency(labId);
    expect(portal.recentRequests.find((r: any) => r.id === id).quotes.map((q: any) => q.version)).toEqual([2, 1]);
  });

  it('a revision racing an approval never charges the buyer a price they did not see', async () => {
    for (let i = 0; i < 10; i++) {
      const id = await request();
      const seen = (await send(id, 1000)).quotes[0];
      const [approved] = await Promise.allSettled([quotes.approve(buyerId, id, { quoteId: seen.id }), send(id, 9000)]);
      const r = (await prisma.testingRequest.findUnique({ where: { id } }))!;
      if (approved.status === 'fulfilled') expect([r.status, Number(r.fee), r.currentQuoteId]).toEqual(['ASSIGNED', 1000, seen.id]);
      else expect([r.status, Number(r.fee)]).toEqual(['QUOTED', 0]);
      expect(await prisma.testingQuote.count({ where: { requestId: id, status: { in: ['SENT', 'APPROVED'] } } })).toBe(1);
    }
  });
});
