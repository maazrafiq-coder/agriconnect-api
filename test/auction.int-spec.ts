/** eAuction against a real PostgreSQL: complete journeys, refusals and simultaneous requests. */
import { PrismaClient } from '@prisma/client';
import { InstitutionsService } from '../src/institutions/institutions.service';
import { TestingService } from '../src/testing/testing.service';
import { TestingQuoteService } from '../src/testing/testing-quote.service';
import { TestingResultsService } from '../src/testing/testing-results.service';
import { TestingReportService } from '../src/testing/testing-report.service';
import { QualityService } from '../src/quality/quality.service';
import { AuctionConfigService, DEFAULT_CONFIG } from '../src/auctions/auction-config.service';
import { LotCertificatesService } from '../src/auctions/lot-certificates.service';
import { AuctionLiveService } from '../src/auctions/auction-live.service';
import { AuctionsService } from '../src/auctions/auctions.service';
import { AuctionBiddingService } from '../src/auctions/auction-bidding.service';
import { AuctionDepositsService } from '../src/auctions/auction-deposits.service';
import { AuctionClosingService } from '../src/auctions/auction-closing.service';
import { QualityCasesService } from '../src/auctions/quality-cases.service';
import { StockService } from '../src/stock/stock.service';
import { ServicesSummaryService } from '../src/stats/services-summary.service';
import { AuctionJobsService } from '../src/auctions/auction-jobs.service';
import { buildServices, connect, describeDb, makeUser, makeWarehouse, uniq } from './helpers/integration';

const DAY = 86_400_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const ok = (r: PromiseSettledResult<any>[]) => r.filter((x) => x.status === 'fulfilled').length;
const file = (name = 'proof.pdf') => ({ filename: `auction-documents/${uniq()}.pdf`, originalname: name, mimetype: 'application/pdf', size: 1000 });

describeDb('eAuction (real database)', () => {
  let prisma: PrismaClient; let svc: ReturnType<typeof buildServices>;
  let cfg: AuctionConfigService, certs: LotCertificatesService, live: AuctionLiveService, auctions: AuctionsService, bidding: AuctionBiddingService, deposits: AuctionDepositsService, closing: AuctionClosingService, cases: QualityCasesService, jobs: AuctionJobsService;
  let testing: TestingService, quotes: TestingQuoteService, results: TestingResultsService, reports: TestingReportService, inst: InstitutionsService;
  let admin: any, operator: any, seller: any, buyer: any, buyer2: any, wh: any, rice: any, metrics: any[]; let labs: any[];
  const as = (u: any) => ({ id: u.id, role: u.role });
  const good: Record<string, string> = { 'Grain Length': '7.1', Moisture: '12', 'Broken Grains': '5', 'Foreign Matter': '0.5', 'Damaged Grains': '1' };

  const person = (role: string, extra: any = {}) => makeUser(prisma, role, { profile: { create: { fullName: `${role} ${uniq()}`, city: 'Lahore' } }, ...extra });

  beforeAll(async () => {
    prisma = await connect(); svc = buildServices(prisma);
    const p = prisma as any;
    inst = new InstitutionsService(p, svc.storage, svc.notifications);
    testing = new TestingService(p, svc.notifications, svc.storage); quotes = new TestingQuoteService(p, svc.notifications); results = new TestingResultsService(p, svc.notifications); reports = new TestingReportService(p, svc.notifications, svc.storage);
    cfg = new AuctionConfigService(p); certs = new LotCertificatesService(p, svc.notifications, svc.storage, svc.stock, cfg); live = new AuctionLiveService(p);
    auctions = new AuctionsService(p, svc.notifications, svc.stock, cfg, certs, live); live.load = (id) => auctions.snapshotById(id);
    bidding = new AuctionBiddingService(p, svc.notifications, svc.stock, auctions, certs, live);
    deposits = new AuctionDepositsService(p, svc.notifications, svc.storage, inst, cfg, auctions);
    closing = new AuctionClosingService(p, svc.notifications, svc.settings, svc.storage, svc.stock, auctions, certs, deposits, live);
    cases = new QualityCasesService(p, svc.notifications, svc.storage, auctions, certs, deposits); jobs = new AuctionJobsService(p, auctions, closing, deposits, cases, cfg);
    await new QualityService(p).seedDefaults();
    for (const u of [['Tons', '1000'], ['KG', '1']]) if (!(await prisma.unit.findFirst({ where: { name: { equals: u[0], mode: 'insensitive' }, categoryId: null } }))) await prisma.unit.create({ data: { name: u[0], symbol: u[0], dimension: 'WEIGHT', factorToBase: u[1] } as any });
    [admin, operator, seller, buyer, buyer2] = await Promise.all([person('ADMIN'), person('WAREHOUSE'), person('FARMER'), person('BUYER'), person('MILLER')]);
    wh = await makeWarehouse(prisma, operator.id, { isVerified: true });
    rice = await prisma.crop.findUniqueOrThrow({ where: { slug: 'rice' } });
    metrics = await certs.requiredMetrics(prisma as any, rice.id);
    expect(metrics.map((m) => m.name).sort()).toEqual(Object.keys(good).sort());
    labs = await Promise.all([1, 2, 3].map(async (n) => {
      const u = await person('TESTING_AGENCY');
      await prisma.testingAgencyProfile.create({ data: { userId: u.id, name: `Lab ${n} ${uniq()}`, city: 'Lahore', province: 'Punjab', services: [], accreditations: ['ISO 17025'], basePrice: 1000, turnaroundHours: 48, isVerified: true } });
      await prisma.labTestService.createMany({ data: metrics.map((m) => ({ agencyId: u.id, cropId: rice.id, metricId: m.id })) });
      return u;
    }));
    await cfg.setEnabled(true, admin.id);
    await cfg.save({ ...DEFAULT_CONFIG, minDurationMinutes: 0 }, admin.id);
  });
  afterAll(async () => { await cfg.save(DEFAULT_CONFIG, admin.id); await cfg.setEnabled(false, admin.id); live.onModuleDestroy(); await prisma.$disconnect(); });

  // ─── helpers ──────────────────────────────────────────────────────────────
  async function stored(owner = seller, tons = 10) {
    const { booking } = (await svc.warehouse.bookStorage(owner.id, { warehouseId: wh.id, commodity: 'Rice', quantityTons: tons, entryDate: new Date().toISOString(), durationDays: 200 } as any)) as any;
    await svc.warehouse.acceptBooking(operator.id, booking.id);
    const receipt: any = await svc.warehouse.issueReceipt(operator.id, booking.id, {}, tons);
    return { bookingId: booking.id as string, receiptId: receipt.id as string };
  }
  /** The laboratory's normal steps, from quotation to report. */
  async function runLab(lab: any, requester: any, requestId: string, values: Record<string, string>) {
    const r: any = await prisma.testingRequest.findUniqueOrThrow({ where: { id: requestId } });
    await quotes.send(lab.id, requestId, { lines: r.requestedMetrics.map((m: any) => ({ metricId: m.id, price: 100 })) } as any);
    await quotes.approve(requester.id, requestId);
    await testing.updateStatus(requestId, lab.id, 'SAMPLE_COLLECTED' as any);
    await testing.updateStatus(requestId, lab.id, 'IN_PROGRESS' as any);
    await results.save(lab.id, requestId, { results: r.requestedMetrics.map((m: any) => ({ metricId: m.id, value: values[m.name] })) });
    await testing.submitReport(requestId, lab.id, {});
  }
  async function certified(owner = seller, tons = 10, values = good) {
    const s = await stored(owner, tons);
    const t = await certs.requestTest(owner.id, { receiptId: s.receiptId, cropId: rice.id, agencyId: labs[0].id, metricIds: [metrics[0].id], preferredDate: at(DAY) });
    await runLab(labs[0], owner, t.id, values);
    const c = await certs.issue(labs[0].id, { requestId: t.id, variety: 'Super Basmati', certifiedTons: tons, sampledAt: new Date().toISOString(), validUntil: at(30 * DAY), sampledByLab: true });
    return { ...s, requestId: t.id, certificateId: c.id };
  }
  const terms = (over: any = {}) => ({
    type: 'SELLER', title: 'Super Basmati, new crop', cropId: rice.id, variety: 'Super Basmati', unit: 'Tons', quantity: 10, deliveryBy: at(20 * DAY), transportBy: 'BUYER', paymentTerms: { type: 'FULL_ADVANCE' }, openingPrice: 100000, increment: 1000,
    startsAt: at(60_000), closesAt: at(3_660_000), extensionWindowSec: 0, extensionSec: 0, tolerances: metrics.map((m) => ({ metricId: m.id, direction: 'EITHER', limit: 0.5 })), inspectionDays: 3, ...over,
  }) as any;
  /** Moves the frozen times, which only a test may do (the trigger is off for this one statement). */
  const shift = (id: string, over: { startsAt?: number; closesAt?: number; decideBy?: number }) => prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
    await tx.auction.update({ where: { id }, data: Object.fromEntries(Object.entries(over).map(([k, ms]) => [k, new Date(Date.now() + ms!)])) });
  });
  async function scheduled(lot: any, over: any = {}) {
    const a = await auctions.create(as(seller), terms({ receiptId: lot.receiptId, certificateId: lot.certificateId, ...over }));
    await auctions.submit(as(seller), a.id);
    await auctions.review(admin.id, a.id, { action: 'APPROVE' });
    return a.id;
  }
  async function started(id: string) { await shift(id, { startsAt: -1000 }); expect(await closing.start(id)).toBe(true); return id; }
  const liveAuction = async (over: any = {}, tons = 10) => { const lot = await certified(seller, tons); return { ...lot, id: await started(await scheduled(lot, over)) }; };
  const end = async (id: string) => { await shift(id, { closesAt: -1 }); return closing.close(id); };
  const bid = async (u: any, id: string, price: number, over: any = {}, key?: string) => { await bidding.join(as(u), id); return bidding.place(as(u), id, { price, ...over }, key); };
  const held = async (receiptId: string) => Number((await svc.stock.position(prisma as any, receiptId)).held);
  async function awarded(over: any = {}) {
    const a = await liveAuction(over);
    await bid(buyer, a.id, 120000);
    await end(a.id);
    const w = await prisma.auctionAward.findFirstOrThrow({ where: { auctionId: a.id } });
    return { ...a, awardId: w.id, orderId: w.orderId! };
  }
  async function delivered(over: any = {}) {
    const w = await awarded(over);
    const pass: any = await svc.warehouse.requestGateOut(operator.id, w.bookingId, undefined, undefined, w.awardId);
    await svc.warehouse.approveGateOut(seller.id, 'FARMER', pass.id);
    await svc.orders.updateStatus(w.orderId, seller.id, 'IN_TRANSIT' as any);
    await svc.orders.updateStatus(w.orderId, buyer.id, 'DELIVERED' as any);
    return w;
  }
  const inspection = (lab = labs[1]) => ({ agencyId: lab.id, preferredDate: at(DAY), sampleLocation: '5 Mill Road, Lahore' });
  async function caseWith(values: Record<string, string>, over: any = {}) {
    const w = await delivered(over);
    const c = await cases.open(as(buyer), w.awardId, inspection());
    await runLab(labs[1], buyer, c.inspection!.id!, values);
    return { ...w, caseId: c.id, view: await cases.get(as(buyer), c.id) };
  }

  // ─── the complete journey ─────────────────────────────────────────────────
  it('certificate, auction, bids, award, release, delivery, inspection within limits, completion', async () => {
    const lot = await certified();
    const a = await auctions.create(as(seller), terms({ receiptId: lot.receiptId, certificateId: lot.certificateId, reservePrice: 110000 }));
    expect(await held(lot.receiptId)).toBe(0); // a draft reserves nothing
    await expect(auctions.detail(a.id, as(buyer))).rejects.toThrow(/not found/);
    await auctions.submit(as(seller), a.id);
    expect(await held(lot.receiptId)).toBe(10);
    await auctions.review(admin.id, a.id, { action: 'APPROVE' });
    await bidding.join(as(buyer), a.id);
    await expect(bidding.place(as(buyer), a.id, { price: 100000 })).rejects.toThrow(/not started/);
    await started(a.id);
    await expect(bidding.place(as(buyer2), a.id, { price: 100000 })).rejects.toThrow(/rules/);
    await bid(buyer2, a.id, 100000);
    const pub: any = await auctions.detail(a.id);
    expect(JSON.stringify(pub)).not.toMatch(/110000|reservePrice/); // hidden, but bidders see that it is not met
    expect(JSON.stringify(pub)).not.toContain(buyer2.id);
    expect(pub.live).toMatchObject({ bestPrice: 100000, reserveMet: false, nextPrice: 101000 });
    await expect(bid(buyer, a.id, 100500)).rejects.toThrow(/101000/);
    const r = await bid(buyer, a.id, 120000);
    expect(r.auction.live).toMatchObject({ bestPrice: 120000, reserveMet: true });
    expect(await closing.close(a.id)).toBe(false); // not yet
    expect(await end(a.id)).toBe(true);
    expect(await closing.close(a.id)).toBe(false); // the job running twice changes nothing
    const w = await prisma.auctionAward.findFirstOrThrow({ where: { auctionId: a.id }, include: { order: { include: { offer: { include: { product: true, rounds: true } } } } } });
    expect(w).toMatchObject({ buyerId: buyer.id, sellerId: seller.id, order: { status: 'CONFIRMED', offer: { status: 'ACCEPTED', product: { status: 'SOLD', auctionId: a.id } } } });
    expect([Number(w.amount), Number(w.order!.totalAmount), Number(w.order!.unitPrice)]).toEqual([1_200_000, 1_200_000, 120_000]);
    expect(await held(lot.receiptId)).toBe(10); // now reserved for the winner

    await expect(svc.orders.updateStatus(w.orderId!, seller.id, 'IN_TRANSIT' as any)).rejects.toThrow(/warehouse still holds/);
    await expect(svc.warehouse.requestGateOut(operator.id, lot.bookingId)).rejects.toThrow(/on hold/); // not free stock
    const first: any = await svc.warehouse.requestGateOut(operator.id, lot.bookingId, 4, undefined, w.id);
    await svc.warehouse.rejectGateOut(seller.id, 'FARMER', first.id, 'Truck not paid');
    expect((await svc.warehouse.getAuctionReleases(operator.id)).find((x) => x.awardId === w.id)?.tons).toBe(10); // back with the winner
    const p1: any = await svc.warehouse.requestGateOut(operator.id, lot.bookingId, 4, undefined, w.id);
    await svc.warehouse.approveGateOut(seller.id, 'FARMER', p1.id);
    await expect(svc.orders.updateStatus(w.orderId!, seller.id, 'IN_TRANSIT' as any)).rejects.toThrow(/warehouse still holds/); // 6 tons left
    const p2: any = await svc.warehouse.requestGateOut(operator.id, lot.bookingId, undefined, undefined, w.id);
    await svc.warehouse.approveGateOut(seller.id, 'FARMER', p2.id);
    expect(Number((await svc.stock.position(prisma as any, lot.receiptId)).balance)).toBe(0);
    await svc.orders.updateStatus(w.orderId!, seller.id, 'IN_TRANSIT' as any);
    await svc.orders.updateStatus(w.orderId!, buyer.id, 'DELIVERED' as any);

    await expect(cases.open(as(buyer), w.id, inspection(labs[0]))).rejects.toThrow(/cannot do this inspection/); // the certifying laboratory
    const c = await cases.open(as(buyer), w.id, inspection());
    await expect(svc.orders.updateStatus(w.orderId!, buyer.id, 'COMPLETED' as any)).rejects.toThrow(/quality case is open/);
    await runLab(labs[1], buyer, c.inspection!.id!, { ...good, Moisture: '12.5' }); // exactly on the limit
    expect((await cases.get(as(seller), c.id)).status).toBe('WITHIN_TOLERANCE');
    await svc.orders.updateStatus(w.orderId!, buyer.id, 'COMPLETED' as any);
    expect(await prisma.transaction.count({ where: { referenceId: w.orderId!, type: 'ORDER_PAYMENT' } })).toBe(1);
    expect((await closing.contract(as(buyer), w.id)).fileName).toMatch(/^AWD-/);
    const d = await auctions.dashboard(buyer.id);
    expect(d.participated.find((x) => x.id === a.id)?.result).toBe('WON');
    expect((await auctions.dashboard(buyer2.id)).participated.find((x) => x.id === a.id)?.result).toBe('LOST');
  });

  // ─── bidding under pressure ───────────────────────────────────────────────
  it('50 simultaneous bids: one leader, a gapless record, nothing lost', async () => {
    const { id } = await liveAuction();
    const people = await Promise.all(Array.from({ length: 50 }, () => person('BUYER')));
    for (const p of people) await bidding.join(as(p), id);
    const r = await Promise.allSettled(people.map((p, i) => bidding.place(as(p), id, { price: 100000 + i * 1000 })));
    const refused = r.filter((x): x is PromiseRejectedResult => x.status === 'rejected');
    expect(refused.every((x) => /must be at least/.test(x.reason.message))).toBe(true); // only because a higher bid came first
    const bids = await prisma.auctionBid.findMany({ where: { auctionId: id }, orderBy: { seq: 'asc' } });
    expect(bids).toHaveLength(ok(r));
    expect(bids.map((b) => b.seq)).toEqual(bids.map((_, i) => i + 1));
    for (let i = 1; i < bids.length; i++) expect(Number(bids[i].price)).toBeGreaterThanOrEqual(Number(bids[i - 1].price) + 1000);
    await shift(id, { closesAt: -1 });
    await Promise.all([closing.close(id), closing.close(id), closing.close(id)]); // three servers at once
    const awards = await prisma.auctionAward.findMany({ where: { auctionId: id } });
    expect(awards).toHaveLength(1);
    expect([Number(awards[0].price), awards[0].bidId]).toEqual([149000, bids[bids.length - 1].id]);
  });

  it('the same price sent by many people at once is accepted once; a repeated request places one bid', async () => {
    const { id } = await liveAuction();
    const people = await Promise.all(Array.from({ length: 10 }, () => person('BUYER')));
    for (const p of people) await bidding.join(as(p), id);
    expect(ok(await Promise.allSettled(people.map((p) => bidding.place(as(p), id, { price: 100000 }))))).toBe(1);
    await bidding.join(as(buyer), id);
    const same = await Promise.allSettled([1, 2, 3].map(() => bidding.place(as(buyer), id, { price: 105000 }, 'same-key-123456')));
    expect(ok(same)).toBe(3);
    expect(await prisma.auctionBid.count({ where: { auctionId: id, participant: { userId: buyer.id } } })).toBe(1);
  });

  it('closing time: refuses late bids even before the closing job runs, and extends for bids near the end up to the limit', async () => {
    const { id } = await liveAuction({ extensionWindowSec: 300, extensionSec: 120, maxExtensions: 2 });
    await bid(buyer, id, 100000);
    expect((await prisma.auction.findUniqueOrThrow({ where: { id } })).extensionCount).toBe(0); // an hour left
    await shift(id, { closesAt: 10_000 });
    const before = (await prisma.auction.findUniqueOrThrow({ where: { id } })).closesAt.getTime();
    expect((await bid(buyer2, id, 101000)).extendedTo?.getTime()).toBe(before + 120_000);
    expect((await bid(buyer, id, 102000)).extendedTo?.getTime()).toBe(before + 240_000);
    expect((await bid(buyer2, id, 103000)).extendedTo).toBeNull(); // the limit of two
    await shift(id, { closesAt: -1 });
    await expect(bidding.place(as(buyer), id, { price: 104000 })).rejects.toThrow(/has closed/);
    await closing.close(id);
    expect(Number((await prisma.auctionAward.findFirstOrThrow({ where: { auctionId: id } })).price)).toBe(103000);
  });

  it('divisible lots: best price first, part quantity only with consent, never more than the lot', async () => {
    const { id, receiptId } = await liveAuction({ allowPartial: true, minBidQuantity: 2 });
    const third = await person('TRADER');
    await expect(bid(buyer, id, 100000, { quantity: 1 })).rejects.toThrow(/smallest quantity/);
    await expect(bid(buyer, id, 100000, { quantity: 11 })).rejects.toThrow(/Only 10/);
    await bid(buyer, id, 110000, { quantity: 6 });
    await bid(buyer2, id, 105000, { quantity: 6, acceptsPartial: true });
    await expect(bid(buyer, id, 111000, { quantity: 4 })).rejects.toThrow(/cannot lower your quantity/);
    await expect(bid(third, id, 105000, { quantity: 2 })).rejects.toThrow(/106000/); // fully covered: must beat the lowest winner
    await end(id);
    const awards = await prisma.auctionAward.findMany({ where: { auctionId: id }, orderBy: { price: 'desc' } });
    expect(awards.map((w) => [w.buyerId, Number(w.quantity), Number(w.quantityTons)])).toEqual([[buyer.id, 6, 6], [buyer2.id, 4, 4]]);
    expect(new Set(awards.map((w) => w.orderId)).size).toBe(2);
    expect(await held(receiptId)).toBe(10);
    const w = awards[0];
    await expect(prisma.auctionAward.create({ data: { auctionId: id, participantId: (await prisma.auctionParticipant.findFirstOrThrow({ where: { auctionId: id, userId: third.id } })).id, bidId: w.bidId, sellerId: w.sellerId, buyerId: third.id, receiptId, certificateId: w.certificateId, quantity: 1, quantityTons: 1, price: 1, amount: 1 } })).rejects.toThrow(/exceed/);
  });

  it('partly sold and unsold auctions free the rest of the goods', async () => {
    const part = await liveAuction({ allowPartial: true });
    await bid(buyer, part.id, 100000, { quantity: 3 });
    await end(part.id);
    expect((await auctions.detail(part.id)).status).toBe('PARTIALLY_AWARDED');
    expect(await held(part.receiptId)).toBe(3);
    const low = await liveAuction({ reservePrice: 150000 });
    await bid(buyer, low.id, 140000);
    await end(low.id);
    expect(await auctions.detail(low.id)).toMatchObject({ status: 'UNSUCCESSFUL', outcomeNote: 'The reserve price was not met.' });
    expect(await held(low.receiptId)).toBe(0);
    const none = await liveAuction(); await end(none.id);
    expect((await auctions.detail(none.id)).outcomeNote).toBe('No bids were made.');
  });

  it('permanent records: the database refuses to change bids, published terms or certificates', async () => {
    const { id, certificateId } = await liveAuction();
    const b = await bid(buyer, id, 100000);
    await expect(prisma.auctionBid.update({ where: { id: b.bid.id }, data: { price: 1 } })).rejects.toThrow(/cannot be changed/);
    await expect(prisma.auctionBid.delete({ where: { id: b.bid.id } })).rejects.toThrow(/permanent/);
    await expect(prisma.auction.update({ where: { id }, data: { reservePrice: 1 } })).rejects.toThrow(/cannot be changed/);
    await expect(prisma.lotCertificate.update({ where: { id: certificateId }, data: { certifiedTons: 99 } })).rejects.toThrow(/cannot be changed/);
    await expect(prisma.auctionEvent.deleteMany({ where: { auctionId: id } })).rejects.toThrow(/permanent/);
  });

  // ─── who may take part ────────────────────────────────────────────────────
  it('refuses the owner, connected accounts, service providers, staff and suspended people', async () => {
    const lot = await certified();
    await prisma.userProfile.update({ where: { userId: seller.id }, data: { iban: `PK00TEST${uniq()}` } });
    const { iban } = await prisma.userProfile.findUniqueOrThrow({ where: { userId: seller.id } });
    const id = await started(await scheduled(lot));
    const linked = await person('BUYER', { profile: { create: { fullName: 'Linked', iban: iban!.toLowerCase().replace('pk', 'PK ') } } });
    await expect(bidding.join(as(seller), id)).rejects.toThrow(/own auction/);
    await expect(bidding.join(as(linked), id)).rejects.toThrow(/shares identity/);
    for (const u of [admin, operator, labs[0]]) await expect(bidding.join(as(u), id)).rejects.toThrow(/account type/);
    const twinA = await person('BUYER', { profile: { create: { fullName: 'A', ntnNumber: '7654321-0' } } }), twinB = await person('BUYER', { profile: { create: { fullName: 'B', ntnNumber: '76543210' } } });
    await bidding.join(as(twinA), id);
    await expect(bidding.join(as(twinB), id)).rejects.toThrow(/Another account/);

    await bid(buyer, id, 100000); await bid(buyer2, id, 120000);
    await auctions.suspend(admin.id, buyer2.id, 'Did not pay for two awards');
    expect((await auctions.snapshotById(id)).bestPrice).toBe(100000); // the suspended bid no longer counts
    await expect(bidding.place(as(buyer2), id, { price: 130000 })).rejects.toThrow(/cannot take part/);
    await auctions.unsuspend(admin.id, buyer2.id);
    await expect(bidding.place(as(buyer2), id, { price: 130000 })).rejects.toThrow(/removed from this auction/);
    const mistake = await bid(twinA, id, 900000);
    await bidding.voidBid(admin.id, id, mistake.bid.id, 'Typing mistake confirmed by the bidder');
    expect((await auctions.snapshotById(id)).nextPrice).toBe(101000);
    expect((await auctions.bidHistory(id)).find((b) => b.id === mistake.bid.id)).toMatchObject({ voided: true, voidReason: 'Typing mistake confirmed by the bidder' });
  });

  it('a stranger cannot see or change drafts, awards, cases, certificates or deposits', async () => {
    const w = await delivered();
    const c = await cases.open(as(buyer), w.awardId, inspection());
    const x = await person('BUYER');
    await expect(closing.getAward(as(x), w.awardId)).rejects.toThrow(/not found/);
    await expect(closing.contract(as(x), w.awardId)).rejects.toThrow(/not found/);
    await expect(closing.reportProblem(as(x), w.awardId, 'Nonsense')).rejects.toThrow(/not found/);
    await expect(cases.get(as(x), c.id)).rejects.toThrow(/not found/);
    await expect(cases.open(as(seller), w.awardId, inspection())).rejects.toThrow(/not found/); // only the buyer
    await expect(cases.withdraw(as(seller), c.id)).rejects.toThrow(/Only the buyer/);
    expect((await cases.get(as(seller), c.id)).inspection).toMatchObject({ id: null, mine: false }); // no way to the price
    const unpublished = await certified();
    await expect(certs.document(as(x), unpublished.certificateId)).rejects.toThrow(/not found/);
    await expect(certs.document(as(x), w.certificateId)).resolves.toMatchObject({ fileName: expect.stringMatching(/^LQC-/) });
    const d = await auctions.create(as(seller), terms({ receiptId: unpublished.receiptId, certificateId: unpublished.certificateId }));
    await expect(auctions.submit(as(x), d.id)).rejects.toThrow(/not found/);
    await expect(auctions.cancel(as(x), d.id, 'Not mine at all')).rejects.toThrow(/not found/);
  });

  // ─── certificates and stock ───────────────────────────────────────────────
  it('blocks missing, foreign, too small, expired, corrected, suspended and revoked certificates', async () => {
    const lot = await certified(), other = await certified();
    const make = (over: any) => auctions.create(as(seller), terms({ receiptId: lot.receiptId, certificateId: lot.certificateId, ...over }));
    const none = await make({ certificateId: undefined });
    await expect(auctions.submit(as(seller), none.id)).rejects.toThrow(/certificate for these goods is required/);
    await expect(make({ certificateId: other.certificateId })).rejects.toThrow(/issued for this crop and warehouse receipt/);
    await expect(auctions.create(as(buyer2), terms({ receiptId: lot.receiptId, certificateId: lot.certificateId }))).rejects.toThrow(/own warehouse receipts/);

    const a = await make({});
    await certs.setStatus(as(labs[0]), lot.certificateId, { status: 'SUSPENDED', reason: 'Checking the sample' });
    await expect(auctions.submit(as(seller), a.id)).rejects.toThrow(/suspended/);
    await certs.setStatus(as(labs[0]), lot.certificateId, { status: 'VALID', reason: 'Sample confirmed' });
    await expect(certs.setStatus(as(labs[1]), lot.certificateId, { status: 'REVOKED', reason: 'Not mine' })).rejects.toThrow(/not found/);
    await auctions.submit(as(seller), a.id);
    await reports.amend(labs[0].id, lot.requestId, { data: JSON.stringify({ baseVersion: 1, reason: 'Mistyped', results: metrics.map((m) => ({ metricId: m.id, value: '9' })) }) });
    await expect(auctions.review(admin.id, a.id, { action: 'APPROVE' })).rejects.toThrow(/corrected its report/);
    const again = await certs.issue(labs[0].id, { requestId: lot.requestId, variety: 'Super Basmati', certifiedTons: 5, sampledAt: new Date().toISOString(), validUntil: at(30 * DAY), sampledByLab: true });
    await expect(certs.issue(labs[0].id, { requestId: lot.requestId, variety: 'Super Basmati', certifiedTons: 5, sampledAt: new Date().toISOString(), validUntil: at(30 * DAY), sampledByLab: true })).rejects.toThrow(/already issued/);
    await auctions.review(admin.id, a.id, { action: 'REJECT', note: 'Use the corrected certificate' });
    expect(await held(lot.receiptId)).toBe(0);
    await auctions.update(as(seller), a.id, terms({ receiptId: lot.receiptId, certificateId: again.id }));
    await expect(auctions.submit(as(seller), a.id)).rejects.toThrow(/covers 5 tons/);

    // Revoked between approval and start: the auction does not start. Revoked while live: it stops.
    const b = await scheduled(other);
    await certs.setStatus(as(labs[0]), other.certificateId, { status: 'REVOKED', reason: 'Wrong sample tested' });
    await shift(b, { startsAt: -1000 }); await closing.start(b);
    expect(await auctions.detail(b)).toMatchObject({ status: 'CANCELLED', cancelReason: expect.stringMatching(/revoked/) });
    const c = await liveAuction();
    await bid(buyer, c.id, 100000);
    await certs.setStatus(as(admin), c.certificateId, { status: 'REVOKED', reason: 'Laboratory under review' });
    await jobs.sweep();
    expect((await auctions.detail(c.id)).status).toBe('CANCELLED');
    expect(await held(c.receiptId)).toBe(0);
    await expect(bidding.place(as(buyer), c.id, { price: 200000 })).rejects.toThrow(/has closed/);
  });

  it('warns the owner, the warehouse and the winner once when storage of auctioned goods is ending', async () => {
    const soon = (receiptId: string, days: number) => prisma.warehouseReceipt.update({ where: { id: receiptId }, data: { expiryDate: new Date(Date.now() + days * DAY) } });
    const told = (userId: string, text: string) => prisma.notification.count({ where: { userId, title: 'Storage period ending', body: { contains: text } } });
    const w = await awarded(); const other = await liveAuction();
    const [r, o] = await Promise.all([w, other].map((x) => prisma.warehouseReceipt.findUniqueOrThrow({ where: { id: x.receiptId } })));
    await soon(w.receiptId, 5); await soon(other.receiptId, 40);
    await jobs.storageEnding(); await jobs.storageEnding();
    const award = await prisma.auctionAward.findUniqueOrThrow({ where: { id: w.awardId } });
    expect([await told(seller.id, r.receiptNumber), await told(operator.id, r.receiptNumber), await told(buyer.id, award.awardNumber!)]).toEqual([1, 1, 1]);
    expect(await told(seller.id, o.receiptNumber)).toBe(0); // 40 days left
    expect(await held(w.receiptId)).toBe(10);               // a warning changes nothing
  });

  it('the administrator summary counts what waits for AgriConnect', async () => {
    const lot = await certified(); const w = await awarded();
    const a = await auctions.create(as(seller), terms({ receiptId: lot.receiptId, certificateId: lot.certificateId }));
    await auctions.submit(as(seller), a.id);
    await closing.reportProblem(as(buyer), w.awardId, 'The seller does not answer');
    // One fixed snapshot, because other test files create auctions at the same time.
    await prisma.$transaction(async (tx) => {
      const after = await new ServicesSummaryService(tx as any, new StockService(tx as any)).summary();
      const review = await tx.auction.findMany({ where: { status: 'SUBMITTED' }, select: { id: true } });
      const problems = await tx.$queryRaw<{ id: string }[]>`SELECT w.id FROM auction_awards w JOIN orders o ON o.id = w."orderId" WHERE w.status = 'CONFIRMED' AND w."problemAt" IS NOT NULL AND o.status NOT IN ('COMPLETED', 'CANCELLED')`;
      expect(review.map((x) => x.id)).toContain(a.id); expect(after.waiting.auctionsToReview).toBe(review.length);
      expect(problems.map((x) => x.id)).toContain(w.awardId); expect(after.waiting.awardProblems).toBe(problems.length);
      expect(JSON.stringify(after)).not.toMatch(/name|phone|price/i); // counts only
    }, { isolationLevel: 'RepeatableRead', timeout: 20000 });
  });

  it('the same goods can be in one place only: auction, listing, second auction or gate-out', async () => {
    const lot = await certified();
    const [a, b] = await Promise.all([1, 2].map(() => auctions.create(as(seller), terms({ receiptId: lot.receiptId, certificateId: lot.certificateId }))));
    expect(ok(await Promise.allSettled([a, b].map((x) => auctions.submit(as(seller), x.id))))).toBe(1);
    expect(await held(lot.receiptId)).toBe(10);
    const listable = () => prisma.$transaction((tx) => svc.stock.assertListable(tx, { receiptId: lot.receiptId, sellerId: seller.id, quantity: 1, unit: 'Tons', category: 'rice' }));
    await expect(listable()).rejects.toThrow(/Only 0 tons are free/);
    await expect(svc.warehouse.requestGateOut(operator.id, lot.bookingId, 1)).rejects.toThrow();
    const open = await prisma.auction.findFirstOrThrow({ where: { receiptId: lot.receiptId, status: 'SUBMITTED' } });
    await auctions.cancel(as(seller), open.id, 'Sold elsewhere instead');
    await expect(listable()).resolves.toBeUndefined();
    await prisma.product.create({ data: { sellerId: seller.id, category: 'rice', name: 'Listed', quantity: 5, unit: 'Tons', askingPrice: 1, minOrderQty: 1, locationCity: 'L', locationProvince: 'P', status: 'ACTIVE', receiptId: lot.receiptId } });
    const c = await auctions.create(as(seller), terms({ receiptId: lot.receiptId, certificateId: lot.certificateId }));
    await expect(auctions.submit(as(seller), c.id)).rejects.toThrow(/already listed/);
  });

  it('cancellation: the owner until the start, AgriConnect afterwards, nobody after the result', async () => {
    const lot = await certified();
    const early = await scheduled(lot);
    await auctions.cancel(as(seller), early, 'Changed my mind');
    expect(await held(lot.receiptId)).toBe(0);
    const id = await started(await scheduled(lot));
    await bid(buyer, id, 100000);
    await expect(auctions.cancel(as(seller), id, 'Price too low')).rejects.toThrow(/only AgriConnect/);
    await auctions.cancel(as(admin), id, 'Suspected collusion');
    expect(await held(lot.receiptId)).toBe(0);
    const w = await awarded();
    await expect(auctions.cancel(as(admin), w.id, 'Too late now')).rejects.toThrow(/already has a result/);
  });

  // ─── procurement ──────────────────────────────────────────────────────────
  it('procurement: certified offers that meet the requirements, buyer chooses, others are freed', async () => {
    const moisture = metrics.find((m) => m.name === 'Moisture');
    const wanted = (over: any = {}) => terms({ type: 'PROCUREMENT', title: 'Need Super Basmati', openingPrice: 130000, locationCity: 'Karachi', locationProvince: 'Sindh', allowPartial: true, requirements: [{ metricId: moisture.id, max: 13 }], ...over });
    const a = await auctions.create(as(buyer), wanted());
    await auctions.submit(as(buyer), a.id); await auctions.review(admin.id, a.id, { action: 'APPROVE' }); await started(a.id);
    const s2 = await person('TRADER'), s3 = await person('MILLER');
    const [l1, l2, wet] = [await certified(seller, 6), await certified(s2, 8), await certified(s3, 10, { ...good, Moisture: '14' })];
    await expect(bid(buyer2, a.id, 120000, { quantity: 5 })).rejects.toThrow(/Choose the laboratory certificate/);
    await expect(bid(s3, a.id, 120000, { quantity: 5, certificateId: wet.certificateId })).rejects.toThrow(/above the maximum of 13/);
    await expect(bid(s3, a.id, 120000, { quantity: 5, certificateId: l1.certificateId })).rejects.toThrow(/Choose the laboratory certificate/);
    await expect(bid(seller, a.id, 131000, { quantity: 6, certificateId: l1.certificateId })).rejects.toThrow(/130000.00 per Tons or less/);
    await bid(seller, a.id, 125000, { quantity: 5, certificateId: l1.certificateId });
    await expect(bid(seller, a.id, 124500, { quantity: 5 })).rejects.toThrow(/124000/);
    const o1 = await bid(seller, a.id, 120000, { quantity: 6, certificateId: l1.certificateId });
    const o2 = await bid(s2, a.id, 122000, { quantity: 8, certificateId: l2.certificateId, acceptsPartial: true });
    expect([await held(l1.receiptId), await held(l2.receiptId)]).toEqual([6, 8]);
    await expect(auctions.offers(as(buyer), a.id)).rejects.toThrow(/once the auction closes/);
    await end(a.id);
    expect((await auctions.detail(a.id)).status).toBe('CLOSED');
    const offers = await auctions.offers(as(buyer), a.id);
    expect(offers.map((o) => [o.price, o.quantity, o.problem])).toEqual([[120000, 6, null], [122000, 8, null]]);
    expect(JSON.stringify(offers)).not.toContain(s2.id);
    await expect(auctions.offers(as(buyer2), a.id)).rejects.toThrow(/not found/);
    const pick = (awards: any[]) => closing.decide(as(buyer), a.id, { awards, reason: 'Best price and quality' });
    await expect(pick([{ bidId: o1.bid.id }, { bidId: o2.bid.id }])).rejects.toThrow(/you chose 14|but chose 14/);
    await expect(pick([{ bidId: o1.bid.id, quantity: 5 }, { bidId: o2.bid.id, quantity: 5 }])).rejects.toThrow(/full 6/);
    expect(ok(await Promise.allSettled([1, 2].map(() => pick([{ bidId: o1.bid.id }, { bidId: o2.bid.id, quantity: 4 }]))))).toBe(1);
    const awards = await prisma.auctionAward.findMany({ where: { auctionId: a.id }, orderBy: { price: 'asc' } });
    expect(awards.map((w) => [w.sellerId, w.buyerId, Number(w.quantity)])).toEqual([[seller.id, buyer.id, 6], [s2.id, buyer.id, 4]]);
    expect([await held(l1.receiptId), await held(l2.receiptId)]).toEqual([6, 4]);

    const b = await auctions.create(as(buyer), wanted({ allowPartial: false, quantity: 6 }));
    await auctions.submit(as(buyer), b.id); await auctions.review(admin.id, b.id, { action: 'APPROVE' }); await started(b.id);
    const l3 = await certified(seller, 6);
    await bid(seller, b.id, 120000, { certificateId: l3.certificateId });
    await end(b.id); await shift(b.id, { decideBy: -1 });
    await expect(closing.decide(as(buyer), b.id, { awards: [{ bidId: o1.bid.id }], reason: 'Too late' })).rejects.toThrow(/time to accept/);
    await jobs.tick();
    expect((await auctions.detail(b.id)).status).toBe('UNSUCCESSFUL');
    expect(await held(l3.receiptId)).toBe(0);
  });

  // ─── quality disputes and defaults ────────────────────────────────────────
  it('quality beyond the limits: no automatic cancellation, second laboratory, administrator cancels the award', async () => {
    const q = await caseWith({ ...good, Moisture: '14' });
    expect(q.view).toMatchObject({ status: 'DISCREPANCY', beyondTolerance: true });
    expect((await prisma.auctionAward.findUniqueOrThrow({ where: { id: q.awardId } })).status).toBe('CONFIRMED'); // nothing happened yet
    await expect(cases.decide(as(admin), q.caseId, { decision: 'VOID', note: 'Beyond the limits' })).rejects.toThrow(/still has time/);
    await expect(svc.orders.updateStatus(q.orderId, buyer.id, 'COMPLETED' as any)).rejects.toThrow(/quality case/);
    await cases.respond(as(seller), q.caseId, 'It got wet on the road');
    await expect(cases.verify(as(seller), q.caseId, inspection(labs[1]))).rejects.toThrow(/cannot do this inspection/); // must be a third laboratory
    const v = await cases.verify(as(seller), q.caseId, inspection(labs[2]));
    await expect(cases.decide(as(admin), q.caseId, { decision: 'VOID', note: 'Beyond the limits' })).rejects.toThrow(/Wait for the laboratory/);
    await runLab(labs[2], seller, v.verification!.id!, { ...good, Moisture: '13.9' });
    await cases.sweep();
    expect(await cases.get(as(admin), q.caseId)).toMatchObject({ status: 'UNDER_REVIEW', verificationBeyond: true });
    const done = await cases.decide(as(admin), q.caseId, { decision: 'VOID', note: 'Two laboratories agree' });
    expect(done).toMatchObject({ status: 'RESOLVED', decision: 'VOID', award: { order: { status: 'CANCELLED' } } });
    expect(await prisma.auctionAward.findUniqueOrThrow({ where: { id: q.awardId } })).toMatchObject({ status: 'VOIDED', faultParty: 'SELLER' });
    expect(await prisma.product.count({ where: { auctionId: q.id, status: { not: 'SOLD' } } })).toBe(0); // never on the marketplace
    expect(await prisma.transaction.count({ where: { referenceId: q.orderId } })).toBe(0);
  });

  it('a second laboratory within the limits prevents cancellation; an agreed reduction is booked', async () => {
    const q = await caseWith({ ...good, Moisture: '14' });
    const v = await cases.verify(as(buyer), q.caseId, inspection(labs[2]));
    await runLab(labs[2], buyer, v.verification!.id!, good);
    await cases.respond(as(seller), q.caseId, 'The second test proves it').catch(() => undefined);
    await expect(cases.decide(as(admin), q.caseId, { decision: 'VOID', note: 'Trying anyway' })).rejects.toThrow(/within the agreed limits/);
    await expect(cases.decide(as(admin), q.caseId, { decision: 'ADJUST', note: 'Nobody agreed yet' })).rejects.toThrow(/Both parties/);
    await cases.adjustment(as(buyer), q.caseId, { amount: 20000 });
    await cases.adjustment(as(seller), q.caseId, { amount: 10000 }); // a counter-proposal clears the buyer's agreement
    expect((await cases.get(as(admin), q.caseId)).adjustment).toEqual({ amount: 10000, buyerAgreed: false, sellerAgreed: true });
    await cases.adjustment(as(buyer), q.caseId, { amount: 10000 });
    await cases.decide(as(admin), q.caseId, { decision: 'ADJUST', note: 'Agreed by both sides' });
    await svc.orders.updateStatus(q.orderId, buyer.id, 'COMPLETED' as any);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: q.orderId } });
    const booked = await prisma.transaction.findFirstOrThrow({ where: { referenceId: q.orderId, type: 'ORDER_PAYMENT' } });
    expect(Number(booked.amount)).toBe(Number(order.netSellerAmount) - 10000);
    const shown: any = await svc.orders.findOne(q.orderId, buyer.id);
    expect(Number(shown.auctionAward.cases[0].adjustmentAmount)).toBe(10000); // the order itself tells both sides
  });

  it('completing the order and opening an inspection at the same moment: exactly one wins', async () => {
    const w = await delivered();
    const r = await Promise.allSettled([cases.open(as(buyer), w.awardId, inspection()), svc.orders.updateStatus(w.orderId, buyer.id, 'COMPLETED' as any)]);
    expect(ok(r)).toBe(1);
    const late = await delivered();
    await prisma.orderStatusHistory.updateMany({ where: { orderId: late.orderId, status: 'DELIVERED' }, data: { createdAt: new Date(Date.now() - 4 * DAY) } });
    await expect(cases.open(as(buyer), late.awardId, inspection())).rejects.toThrow(/3 days to order an inspection have passed/);
  });

  it('a default: parties cannot cancel an award themselves, AgriConnect can, and the goods become free again', async () => {
    const w = await awarded();
    await expect(svc.orders.updateStatus(w.orderId, buyer.id, 'CANCELLED' as any, 'Found it cheaper')).rejects.toThrow(/binding/);
    await closing.reportProblem(as(seller), w.awardId, 'The buyer has not paid');
    await closing.voidByAdmin(as(admin), w.awardId, { reason: 'Buyer did not pay', faultParty: 'BUYER' });
    expect(await held(w.receiptId)).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: w.orderId } })).status).toBe('CANCELLED');
    await expect(closing.voidByAdmin(as(admin), w.awardId, { reason: 'Buyer did not pay', faultParty: 'BUYER' })).rejects.toThrow(/already cancelled/);
    const d = await awarded();
    await svc.orders.updateStatus(d.orderId, buyer.id, 'DISPUTED' as any, 'Seller refuses to load');
    await svc.orders.adminResolveDispute(d.orderId, admin.id, 'cancelled', 'Seller refused delivery');
    expect((await prisma.auctionAward.findUniqueOrThrow({ where: { id: d.awardId } })).status).toBe('VOIDED');
    expect(await held(d.receiptId)).toBe(0);
    expect(await prisma.product.count({ where: { auctionId: d.id, status: 'ACTIVE' } })).toBe(0);
  });

  // ─── deposits ─────────────────────────────────────────────────────────────
  it('deposits: off by default, verified by the bank only, refunded to losers, forfeited only by decision', async () => {
    const lot = await certified();
    await expect(auctions.create(as(seller), terms({ receiptId: lot.receiptId, participantDeposit: 50000 }))).rejects.toThrow(/not available/);
    await expect(cfg.save({ depositsEnabled: true }, admin.id)).rejects.toThrow(/approved partner bank/);
    const [manager, outsider] = await Promise.all([person('BANK'), person('BANK')]);
    const mk = (name: string, u: any) => prisma.institution.create({ data: { type: 'BANK', name, licenceNumber: uniq(), licenceAuthority: 'Test', licenceExpiresAt: new Date(Date.now() + 90 * DAY), address: 'x', city: 'L', contactName: 'x', contactEmail: 'x@example.test', contactPhone: '0', status: 'APPROVED', createdById: u.id, members: { create: { userId: u.id, memberRole: 'MANAGER', addedById: u.id } } } as any });
    const bank = await mk('Deposit Bank', manager); await mk('Other Bank', outsider);
    try {
      await cfg.save({ depositsEnabled: true, depositInstitutionId: bank.id, depositInstructions: 'Pay at any branch, quoting the auction number.' }, admin.id);
      const id = await started(await scheduled(lot, { participantDeposit: 50000 }));
      const pay = async (u: any) => { await bidding.join(as(u), id); await deposits.report(as(u), id, { paidOn: new Date().toISOString(), reference: `REF-${uniq()}` }, file()); return (await prisma.auctionDeposit.findFirstOrThrow({ where: { auctionId: id, userId: u.id }, orderBy: { createdAt: 'desc' } })).id; };
      const x = await person('BUYER');
      const [d1, d2] = [await pay(buyer), await pay(x)];
      await expect(bidding.place(as(buyer), id, { price: 100000 })).rejects.toThrow(/bank must confirm/); // a receipt alone proves nothing
      await expect(deposits.verify(outsider.id, d1, { action: 'VERIFY' })).rejects.toThrow(/not found/);
      await deposits.verify(manager.id, d1, { action: 'REJECT', note: 'No such payment arrived' });
      await expect(bidding.place(as(buyer), id, { price: 100000 })).rejects.toThrow(/bank must confirm/);
      const d3 = await pay(buyer);
      await deposits.verify(manager.id, d3, { action: 'VERIFY' }); await deposits.verify(manager.id, d2, { action: 'VERIFY' });
      await bidding.place(as(x), id, { price: 100000 }); await bidding.place(as(buyer), id, { price: 101000 });
      await end(id);
      const status = async (d: string) => (await prisma.auctionDeposit.findUniqueOrThrow({ where: { id: d } })).status;
      expect([await status(d2), await status(d3)]).toEqual(['REFUND_DUE', 'VERIFIED']);
      await expect(deposits.outcome(manager.id, d3, { outcome: 'FORFEITED', reference: 'F-1' })).rejects.toThrow(/after AgriConnect decides/);
      await expect(deposits.outcome(manager.id, d2, { outcome: 'ADJUSTED', reference: 'A-1' })).rejects.toThrow(/winning buyer/);
      await deposits.outcome(manager.id, d2, { outcome: 'REFUNDED', reference: 'R-1' });
      const w = await prisma.auctionAward.findFirstOrThrow({ where: { auctionId: id } });
      await closing.voidByAdmin(as(admin), w.id, { reason: 'Buyer did not pay', faultParty: 'BUYER', forfeitDeposit: true });
      expect(await status(d3)).toBe('FORFEIT_DUE');
      await deposits.outcome(manager.id, d3, { outcome: 'FORFEITED', reference: 'F-1' });
      expect([await status(d2), await status(d3)]).toEqual(['REFUNDED', 'FORFEITED']);
    } finally { await cfg.save({ ...DEFAULT_CONFIG, minDurationMinutes: 0 }, admin.id); }
  });

  it('live updates reach watchers after a bid, also when another server saved it', async () => {
    const { id } = await liveAuction();
    const seen: any[] = [];
    const sub = live.watch(id).subscribe((e) => { if (e.type === 'state') seen.push(e.data); });
    await bid(buyer, id, 100000);
    await prisma.auction.update({ where: { id }, data: { version: { increment: 1 } } }); // as another server would
    const v = (await prisma.auction.findUniqueOrThrow({ where: { id } })).version;
    for (let i = 0; i < 40 && !seen.some((s) => s.version === v); i++) await new Promise((r) => setTimeout(r, 100));
    sub.unsubscribe();
    expect(seen[seen.length - 1]).toMatchObject({ version: v, bestPrice: 100000, bids: 1 });
    expect(JSON.stringify(seen)).not.toContain(buyer.id);
    expect(live.watching).toBe(0);
  });

  it('switched off: nothing new can be created, a running auction continues', async () => {
    const a = await liveAuction(); const lot = await certified();
    await cfg.setEnabled(false, admin.id);
    try {
      expect((await auctions.list({})).data).toEqual([]);
      await expect(auctions.create(as(seller), terms({ receiptId: lot.receiptId }))).rejects.toThrow(/not open yet/);
      await bid(buyer, a.id, 100000); await end(a.id);
      expect((await auctions.detail(a.id)).status).toBe('AWARDED');
    } finally { await cfg.setEnabled(true, admin.id); }
  });

  it('the clock still closes a running auction after auctions were turned off', async () => {
    const a = await liveAuction();
    await bid(buyer, a.id, 100000);
    await cfg.setEnabled(false, admin.id);
    try {
      expect(await jobs.openWork()).toBe(true);
      await jobs.sweep();
      await shift(a.id, { closesAt: -1 });
      await jobs.tick();
      expect((await auctions.detail(a.id)).status).toBe('AWARDED');
    } finally { await cfg.setEnabled(true, admin.id); }
  });
});
