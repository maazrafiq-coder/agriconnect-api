import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { TestingQuoteService } from './testing-quote.service';
import { TestingFlowService } from './testing-flow.service';
import { TestingService } from './testing.service';
import { TestingController } from './testing.controller';
import { sellerSafeEvents, sellerSafeStatus } from './testing-status.util';

// Minimal in-memory Prisma stand-in for the quotation flow.
function fake() {
  let n = 0;
  const t: any = {
    testingRequest: [] as any[], testingQuote: [] as any[], testingStatusEvent: [] as any[], auditLog: [] as any[],
    user: [{ id: 'buyer1', profile: { fullName: 'Ali Buyer' } }, { id: 'buyer2', profile: { fullName: 'Other' } }, { id: 'seller1', profile: { fullName: 'Sam Seller' } }],
    testingAgencyProfile: [{ userId: 'lab1', name: 'Lab One', city: 'Lahore' }, { userId: 'lab2', name: 'Lab Two', city: 'Multan' }],
    labTestService: [
      { agencyId: 'lab1', cropId: 'c1', metricId: 'm1', isActive: true, indicativePrice: 1500 },
      { agencyId: 'lab1', cropId: 'c1', metricId: 'm2', isActive: true, indicativePrice: null },
    ],
  };
  const m = (r: any, w: any = {}): boolean => Object.entries(w).every(([k, v]: any) => {
    if (k === 'request') return m(t.testingRequest.find((x: any) => x.id === r.requestId) ?? {}, v);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('in' in v) return v.in.includes(r[k]);
      if ('notIn' in v) return !v.notIn.includes(r[k]);
      if ('lt' in v) return r[k] < v.lt;
    }
    return r[k] === v;
  });
  const coll = (name: string, extra: any = {}) => ({
    findUnique: async ({ where }: any) => { const k = Object.keys(where)[0]; const r = t[name].find((x: any) => x[k] === where[k]); return r ? { ...r } : null; },
    findFirst: async ({ where, orderBy }: any = {}) => { let rs = t[name].filter((x: any) => m(x, where)); if (orderBy?.version) rs = [...rs].sort((a, b) => b.version - a.version); return rs[0] ? { ...rs[0] } : null; },
    findMany: async ({ where, orderBy, include }: any = {}) => {
      let rs = t[name].filter((x: any) => m(x, where)).map((x: any) => ({ ...x }));
      if (orderBy?.version) rs.sort((a: any, b: any) => (orderBy.version === 'desc' ? b.version - a.version : a.version - b.version));
      if (include?.request) rs = rs.map((q: any) => ({ ...q, request: t.testingRequest.find((x: any) => x.id === q.requestId) }));
      return rs;
    },
    create: async ({ data }: any) => { const r = { id: `${name}${++n}`, createdAt: new Date(Date.now() + n), ...data }; t[name].push(r); return { ...r }; },
    update: async ({ where, data }: any) => { const r = t[name].find((x: any) => x.id === where.id); Object.assign(r, data); return { ...r }; },
    updateMany: async ({ where, data }: any) => { const rs = t[name].filter((x: any) => m(x, where)); rs.forEach((r: any) => Object.assign(r, data)); return { count: rs.length }; },
    ...extra,
  });
  const prisma: any = {
    testingRequest: coll('testingRequest'), testingQuote: coll('testingQuote'), testingStatusEvent: coll('testingStatusEvent'),
    auditLog: coll('auditLog'), user: coll('user'), testingAgencyProfile: coll('testingAgencyProfile'), labTestService: coll('labTestService'),
    $transaction: async (fn: any) => fn(prisma),
  };
  return { prisma, t };
}

const METRICS = [{ id: 'm1', name: 'Moisture', unit: '%', valueType: 'QUANTITATIVE' }, { id: 'm2', name: 'Broken Grains', unit: '%', valueType: 'QUANTITATIVE' }];
const base = (o: any = {}) => ({
  id: 'r1', requestNumber: 'TST-2026-000001', requesterId: 'buyer1', agencyId: 'lab1', sellerId: 'seller1', productId: 'p1', cropId: 'c1',
  status: 'REQUESTED', fee: 0, requestedMetrics: METRICS, servicesRequested: ['Moisture', 'Broken Grains'], productSnapshot: { name: 'Super Kernel' },
  sampleLocation: 'Warehouse 4', scheduledDate: new Date(Date.now() + 5 * 86400_000), proposedLocation: 'Warehouse 4', proposedDate: new Date(), forwardedAt: new Date(), sellerRespondedAt: new Date(),
  notes: null, currentQuoteId: null, createdAt: new Date(), ...o,
});
const lines = (a = 1500, b = 900) => [{ metricId: 'm1', price: a }, { metricId: 'm2', price: b }];

describe('Milestone 4A — laboratory quotation + buyer approval', () => {
  let f: ReturnType<typeof fake>; let svc: TestingQuoteService; let notes: any[];
  beforeEach(() => {
    f = fake(); notes = [];
    f.t.testingRequest.push(base());
    svc = new TestingQuoteService(f.prisma, { notify: async (x: any) => { notes.push(x); } } as any);
  });
  const quoteIt = (o: any = {}) => svc.send('lab1', 'r1', { lines: lines(), validDays: 7, turnaroundDays: 5, ...o } as any);

  describe('laboratory sends a quotation', () => {
    it('pre-fills the draft from the lab\'s own indicative prices', async () => {
      const d = await svc.draft('lab1', 'r1');
      expect(d.lines).toEqual([{ metricId: 'm1', name: 'Moisture', unit: '%', price: 1500 }, { metricId: 'm2', name: 'Broken Grains', unit: '%', price: null }]);
    });
    it('moves REQUESTED -> QUOTED, totals the lines, records the trail and tells only the buyer', async () => {
      const v: any = await quoteIt({ otherCharges: 500, otherChargesLabel: 'Travel' });
      expect(f.t.testingRequest[0]).toMatchObject({ status: 'QUOTED', currentQuoteId: v.quotes[0].id });
      expect(v.quotes[0]).toMatchObject({ version: 1, status: 'SENT', subtotal: 2400, total: 2900, otherCharges: 500, currency: 'PKR', turnaroundDays: 5 });
      expect(f.t.testingStatusEvent.at(-1)).toMatchObject({ fromStatus: 'REQUESTED', toStatus: 'QUOTED', actorRole: 'LAB' });
      expect(notes.map((x) => x.userId)).toEqual(['buyer1']);
    });
    it('does not leak the price into the history comment', async () => {
      await quoteIt();
      expect(JSON.stringify(f.t.testingStatusEvent.map((e: any) => e.comment))).not.toMatch(/2400|1500|900/);
    });
    it.each([
      ['a missing price', { lines: [{ metricId: 'm1', price: 10 }] }],
      ['an unrequested test', { lines: [...lines(), { metricId: 'm9', price: 5 }] }],
      ['a duplicated test', { lines: [...lines(), { metricId: 'm1', price: 5 }] }],
      ['a zero total', { lines: lines(0, 0) }],
      ['a past validity', { validUntil: new Date(Date.now() - 1000).toISOString(), validDays: undefined }],
      ['validity beyond 90 days', { validDays: undefined, validUntil: new Date(Date.now() + 120 * 86400_000).toISOString() }],
    ])('refuses %s', async (_n, o) => {
      await expect(quoteIt(o)).rejects.toThrow(BadRequestException);
      expect(f.t.testingRequest[0].status).toBe('REQUESTED');
    });
    it('hides requests that are not the lab\'s, are still awaiting the seller, or pre-date quotations', async () => {
      await expect(svc.send('lab2', 'r1', { lines: lines() } as any)).rejects.toThrow(NotFoundException);
      f.t.testingRequest[0].status = 'AWAITING_SELLER';
      await expect(quoteIt()).rejects.toThrow(NotFoundException);
      f.t.testingRequest[0] = base({ sellerId: null, requestedMetrics: null });
      await expect(quoteIt()).rejects.toThrow(/pre-dates/);
    });
    it('a revision supersedes the earlier version', async () => {
      await quoteIt();
      const v: any = await quoteIt({ lines: lines(1400, 800) });
      expect(v.quotes.map((q: any) => [q.version, q.status])).toEqual([[2, 'SENT'], [1, 'SUPERSEDED']]);
      expect(f.t.testingRequest[0].currentQuoteId).toBe(v.quotes[0].id);
    });
  });

  describe('buyer answers', () => {
    it('approving assigns the test, sets the fee to the quoted total and notifies lab + seller (without prices)', async () => {
      await quoteIt();
      notes.length = 0;
      const v: any = await svc.approve('buyer1', 'r1');
      expect(f.t.testingRequest[0]).toMatchObject({ status: 'ASSIGNED', fee: 2400 });
      expect(v.quotes[0].status).toBe('APPROVED');
      expect(f.t.testingStatusEvent.at(-1)).toMatchObject({ fromStatus: 'QUOTED', toStatus: 'ASSIGNED', actorRole: 'BUYER' });
      expect(notes.map((x) => x.userId).sort()).toEqual(['lab1', 'seller1']);
      expect(JSON.stringify(notes.find((x) => x.userId === 'seller1'))).not.toMatch(/2400|price|quot/i);
    });
    it('cannot be approved twice, by another buyer, or without a quotation', async () => {
      await expect(svc.approve('buyer1', 'r1')).rejects.toThrow(BadRequestException);
      await quoteIt();
      await expect(svc.approve('buyer2', 'r1')).rejects.toThrow(NotFoundException);
      await svc.approve('buyer1', 'r1');
      await expect(svc.approve('buyer1', 'r1')).rejects.toThrow(BadRequestException);
    });
    it('rejecting needs a reason, moves to QUOTE_REJECTED and lets the lab re-quote', async () => {
      await quoteIt();
      await expect(svc.reject('buyer1', 'r1', { reason: ' ' })).rejects.toThrow(BadRequestException);
      await svc.reject('buyer1', 'r1', { reason: 'Too expensive' });
      expect(f.t.testingRequest[0].status).toBe('QUOTE_REJECTED');
      expect(f.t.testingQuote[0]).toMatchObject({ status: 'REJECTED', responseNote: 'Too expensive' });
      expect(notes.at(-1)).toMatchObject({ userId: 'lab1' });
      const v: any = await quoteIt({ lines: lines(1000, 500) });
      expect(f.t.testingRequest[0].status).toBe('QUOTED');
      expect(v.quotes[0].version).toBe(2);
    });
    it('an expired quotation cannot be approved; it is closed, recorded and can be re-quoted', async () => {
      await quoteIt();
      f.t.testingQuote[0].validUntil = new Date(Date.now() - 1000);
      await expect(svc.approve('buyer1', 'r1')).rejects.toThrow(/expired/);
      expect(f.t.testingRequest[0].status).toBe('QUOTE_EXPIRED');
      expect(f.t.testingQuote[0].status).toBe('EXPIRED');
      expect(f.t.testingStatusEvent.at(-1)).toMatchObject({ toStatus: 'QUOTE_EXPIRED', actorRole: 'SYSTEM' });
      await quoteIt();
      expect(f.t.testingRequest[0].status).toBe('QUOTED');
    });
    it('cancelling from QUOTED withdraws the open quotation', async () => {
      await quoteIt();
      await svc.cancel('buyer1', 'r1', 'No longer needed');
      expect(f.t.testingRequest[0].status).toBe('CANCELLED');
      expect(f.t.testingQuote[0].status).toBe('WITHDRAWN');
    });
    it('cannot cancel once the test is approved (use the sample-stage rules instead)', async () => {
      await quoteIt(); await svc.approve('buyer1', 'r1');
      await expect(svc.cancel('buyer1', 'r1')).rejects.toThrow(BadRequestException);
    });
  });

  describe('laboratory declines', () => {
    it('needs a reason, closes the request, withdraws any quote and tells buyer and seller', async () => {
      await expect(svc.decline('lab1', 'r1', { reason: '' })).rejects.toThrow(BadRequestException);
      await quoteIt(); notes.length = 0;
      await svc.decline('lab1', 'r1', { reason: 'Equipment under maintenance' });
      expect(f.t.testingRequest[0]).toMatchObject({ status: 'LAB_REJECTED', labRejectReason: 'Equipment under maintenance' });
      expect(f.t.testingQuote[0].status).toBe('WITHDRAWN');
      expect(notes.map((x) => x.userId).sort()).toEqual(['buyer1', 'seller1']);
      expect(JSON.stringify(notes.find((x) => x.userId === 'seller1'))).not.toMatch(/maintenance/);
      await expect(quoteIt()).rejects.toThrow(BadRequestException);
    });
  });

  describe('who can read quotations', () => {
    it('buyer, quoting lab and admin can; the seller and strangers get a 404', async () => {
      await quoteIt();
      expect(await svc.list('r1', 'buyer1', 'BUYER')).toHaveLength(1);
      expect(await svc.list('r1', 'lab1', 'TESTING_AGENCY')).toHaveLength(1);
      expect(await svc.list('r1', 'admin', 'ADMIN')).toHaveLength(1);
      await expect(svc.list('r1', 'seller1', 'FARMER')).rejects.toThrow(NotFoundException);
      await expect(svc.list('r1', 'lab2', 'TESTING_AGENCY')).rejects.toThrow(NotFoundException);
    });
  });

  describe('seller never learns the price (price confidentiality)', () => {
    const mk = () => {
      const flow = new TestingFlowService(f.prisma, { notify: async () => {} } as any);
      return flow;
    };
    it('collapses every quote state to REQUESTED', () => {
      for (const s of ['QUOTED', 'LAB_REJECTED', 'QUOTE_REJECTED', 'QUOTE_EXPIRED']) expect(sellerSafeStatus(s)).toBe('REQUESTED');
      expect(sellerSafeStatus('ASSIGNED')).toBe('ASSIGNED');
    });
    it('drops quote events from the seller trail and redacts the approval', async () => {
      await quoteIt(); await svc.approve('buyer1', 'r1', { note: 'Fine at Rs 2,400' });
      const rows = sellerSafeEvents(f.t.testingStatusEvent as any[]);
      expect(rows.map((e: any) => e.toStatus)).toEqual(['ASSIGNED']);
      expect(JSON.stringify(rows)).not.toMatch(/2,?400|quot/i);
    });
    it('the seller history endpoint applies the filter', async () => {
      await quoteIt();
      const flow = mk();
      const h = await flow.history('r1', 'seller1', 'FARMER');
      expect(h.map((e: any) => e.to)).not.toContain('QUOTED');
      const buyerH = await flow.history('r1', 'buyer1', 'BUYER');
      expect(buyerH.map((e: any) => e.to)).toContain('QUOTED');
    });
    it('the seller view of a quoted request is just "with the laboratory", with no fee or quote fields', async () => {
      await quoteIt();
      f.t.testingRequest[0].fee = 2400;
      f.prisma.testingRequest.findFirst = async ({ where }: any) => { const r = f.t.testingRequest.find((x: any) => x.id === where.id && x.sellerId === where.sellerId); return r ? { ...r, requester: f.t.user[0], agency: { name: 'Lab One', city: 'Lahore' } } : null; };
      const v: any = await mk().sellerGet('seller1', 'r1');
      expect(v.status).toBe('REQUESTED');
      expect(JSON.stringify(v)).not.toMatch(/fee|quote|price|total|2400|1500/i);
    });
  });

  describe('legacy status endpoint', () => {
    it('cannot assign a quoted-flow request by hand or let the lab cancel it silently', async () => {
      const ts = new TestingService(f.prisma, { notify: async () => {} } as any, {} as any);
      f.prisma.testingRequest.findUnique = async ({ where }: any) => ({ ...f.t.testingRequest.find((x: any) => x.id === where.id) });
      await expect(ts.updateStatus('r1', 'lab1', 'ASSIGNED' as any)).rejects.toThrow(/quotation/);
      await expect(ts.updateStatus('r1', 'lab1', 'CANCELLED' as any)).rejects.toThrow(/Decline/);
    });
    it('still lets legacy requests (no seller step) be assigned directly', async () => {
      f.t.testingRequest[0] = base({ sellerId: null, requestedMetrics: null });
      const ts = new TestingService(f.prisma, { notify: async () => {} } as any, {} as any);
      f.prisma.testingRequest.findUnique = async ({ where }: any) => ({ ...f.t.testingRequest.find((x: any) => x.id === where.id) });
      await ts.updateStatus('r1', 'lab1', 'ASSIGNED' as any);
      expect(f.t.testingRequest[0].status).toBe('ASSIGNED');
    });
  });
});

// Milestone 5: direct (non-product-page) requests use the same quotation flow.
describe('Milestone 5 — direct requests are quoted too', () => {
  it('quotes by service name, then approval assigns and sets the fee; no seller is involved', async () => {
    const f = fake(); const notes: any[] = [];
    f.t.testingRequest.push(base({ sellerId: null, cropId: null, forwardedAt: null, requestedMetrics: [{ id: 'MOISTURE', name: 'MOISTURE', unit: null, valueType: null }] }));
    const svc = new TestingQuoteService(f.prisma, { notify: async (x: any) => { notes.push(x); } } as any);
    const d = await svc.draft('lab1', 'r1');
    expect(d.lines).toEqual([{ metricId: 'MOISTURE', name: 'MOISTURE', unit: null, price: null }]);
    await svc.send('lab1', 'r1', { lines: [{ metricId: 'MOISTURE', price: 1200 }], validDays: 5 } as any);
    expect(f.t.testingRequest[0].status).toBe('QUOTED');
    await svc.approve('buyer1', 'r1');
    expect(f.t.testingRequest[0]).toMatchObject({ status: 'ASSIGNED', fee: 1200 });
    expect(notes.map((x) => x.userId)).toEqual(['buyer1', 'lab1']);
  });
  it('the status endpoint no longer lets the lab skip the quotation on a direct request', async () => {
    const f = fake();
    f.t.testingRequest.push(base({ sellerId: null, requestedMetrics: [{ id: 'MOISTURE', name: 'MOISTURE' }] }));
    f.prisma.testingRequest.findUnique = async ({ where }: any) => ({ ...f.t.testingRequest.find((x: any) => x.id === where.id) });
    const ts = new TestingService(f.prisma, { notify: async () => {} } as any, {} as any);
    await expect(ts.updateStatus('r1', 'lab1', 'ASSIGNED' as any)).rejects.toThrow(/quotation/);
  });
  it('a buyer cancelling a direct request tells the lab', async () => {
    const f = fake(); const notes: any[] = [];
    f.t.testingRequest.push(base({ sellerId: null, forwardedAt: null, requestedMetrics: [{ id: 'A', name: 'A' }] }));
    const svc = new TestingQuoteService(f.prisma, { notify: async (x: any) => { notes.push(x); } } as any);
    await svc.cancel('buyer1', 'r1');
    expect(notes.map((x) => x.userId)).toEqual(['lab1']);
  });
});

// Lab improvements M1: the full quotation history is kept, and an answer applies only to the version the buyer saw.
describe('Quotation revision history', () => {
  let f: ReturnType<typeof fake>; let svc: TestingQuoteService; let notes: any[];
  beforeEach(() => {
    f = fake(); notes = [];
    f.t.testingRequest.push(base());
    svc = new TestingQuoteService(f.prisma, { notify: async (x: any) => { notes.push(x); } } as any);
  });
  const send = (o: any = {}) => svc.send('lab1', 'r1', { lines: lines(), validDays: 7, ...o } as any);

  it('refuses to approve a version the buyer was not looking at, and changes nothing', async () => {
    const v1: any = await send();
    await send({ lines: lines(5000, 5000) });
    await expect(svc.approve('buyer1', 'r1', { quoteId: v1.quotes[0].id })).rejects.toThrow(ConflictException);
    expect(f.t.testingRequest[0]).toMatchObject({ status: 'QUOTED', fee: 0 });
    expect(f.t.testingQuote.map((q: any) => q.status)).toEqual(['SUPERSEDED', 'SENT']);
  });
  it('refuses to decline a version the buyer was not looking at', async () => {
    const v1: any = await send();
    await send({ lines: lines(1000, 500) });
    await expect(svc.reject('buyer1', 'r1', { quoteId: v1.quotes[0].id, reason: 'Too expensive' })).rejects.toThrow(ConflictException);
    expect(f.t.testingRequest[0].status).toBe('QUOTED');
  });
  it('approves the current version by id; clients that send no id keep working', async () => {
    const v: any = await send();
    await svc.approve('buyer1', 'r1', { quoteId: v.quotes[0].id });
    expect(f.t.testingRequest[0]).toMatchObject({ status: 'ASSIGNED', fee: 2400 });
    f.t.testingRequest[0] = base({ id: 'r2' });
    await svc.send('lab1', 'r2', { lines: lines() } as any);
    await svc.approve('buyer1', 'r2');
    expect(f.t.testingRequest[0].status).toBe('ASSIGNED');
  });
  it('approving a revision leaves every rate and charge of the earlier versions as they were sent', async () => {
    await send({ otherCharges: 500, otherChargesLabel: 'Travel', note: 'First price' });
    await svc.reject('buyer1', 'r1', { reason: 'Too expensive' });
    const v2: any = await send({ lines: lines(1000, 500), revisionReason: '  Discount agreed  ' });
    const r: any = await svc.approve('buyer1', 'r1', { quoteId: v2.quotes[0].id });
    expect(r.quotes.map((q: any) => [q.version, q.status, q.total])).toEqual([[2, 'APPROVED', 1500], [1, 'REJECTED', 2900]]);
    expect(r.quotes[0].revisionReason).toBe('Discount agreed');
    expect(r.quotes[1]).toMatchObject({ subtotal: 2400, otherCharges: 500, otherChargesLabel: 'Travel', note: 'First price', responseNote: 'Too expensive', revisionReason: null });
    expect(r.quotes[1].lines.map((l: any) => l.price)).toEqual([1500, 900]);
  });
  it('a first quotation never carries a revision reason; a revision is announced as one', async () => {
    const v1: any = await send({ revisionReason: 'not a revision' });
    expect(v1.quotes[0].revisionReason).toBeNull();
    await send({ revisionReason: 'Cheaper by 500' });
    expect(notes.at(-1).title).toMatch(/^Revised quotation received/);
    expect(JSON.stringify(f.t.testingStatusEvent)).not.toMatch(/Cheaper by 500/);
  });
  it('the lab portal receives its quotations, with expired ones closed first', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma: any = { testingAgencyProfile: { findUnique: async () => ({ userId: 'lab1' }) }, testingRequest: { findMany, count: async () => 0 } };
    const expireStale = jest.fn().mockResolvedValue(undefined);
    const ctrl = new TestingController(new TestingService(prisma, {} as any, {} as any), {} as any, { expireStale } as any, {} as any, {} as any);
    await ctrl.getMyAgency('lab1');
    expect(expireStale).toHaveBeenCalledWith({ agencyId: 'lab1' });
    expect(findMany.mock.calls[0][0]).toMatchObject({ where: { agencyId: 'lab1' }, include: { quotes: { orderBy: { version: 'desc' } } } });
  });
});
