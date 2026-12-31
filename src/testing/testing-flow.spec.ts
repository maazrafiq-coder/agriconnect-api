import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { TestingFlowService } from './testing-flow.service';
import { TestingService } from './testing.service';

// In-memory stand-in covering only what the seller-confirmation flow touches.
function fake() {
  let n = 0;
  const t: any = {
    product: [{ id: 'p1', sellerId: 'seller1', status: 'ACTIVE', name: 'Super Kernel Basmati', category: 'rice', quantity: 10000, unit: 'kg', locationCity: 'Gujranwala', riceDetails: { variety: 'Super Kernel', stage: 'MILLED_WHITE' } }],
    crop: [{ id: 'c1', name: 'Rice', slug: 'rice', categorySlug: 'rice', isActive: true, sortOrder: 0, stages: [{ id: 'st1', name: 'Milled white' }] }],
    labTestService: [
      { agencyId: 'lab1', cropId: 'c1', stageId: null, metricId: 'm1', isActive: true, indicativePrice: 1500, metric: { id: 'm1', name: 'Moisture', unit: '%', valueType: 'QUANTITATIVE', status: 'APPROVED', isActive: true } },
      { agencyId: 'lab1', cropId: 'c1', stageId: null, metricId: 'm2', isActive: true, indicativePrice: 900, metric: { id: 'm2', name: 'Broken Grains', unit: '%', valueType: 'QUANTITATIVE', status: 'APPROVED', isActive: true } },
    ],
    testingAgencyProfile: [{ userId: 'lab1', name: 'Lab One', city: 'Lahore', province: 'Punjab', isVerified: true, rating: 4, isActive: true }],
    user: [{ id: 'buyer1', profile: { fullName: 'Ali Buyer', city: 'Karachi' } }, { id: 'seller1', profile: { fullName: 'Sam Seller' } }],
    transportProfile: [{ userId: 'truck1', companyName: 'Fast Movers', isActive: true }, { userId: 'truck2', companyName: 'Delisted Movers', isActive: false }],
    testingRequest: [] as any[], testingStatusEvent: [] as any[], auditLog: [] as any[],
  };
  const match = (r: any, w: any = {}): boolean => Object.entries(w).every(([k, v]: any) => v && typeof v === 'object' && 'notIn' in v ? !v.notIn.includes(r[k]) : v && typeof v === 'object' && 'in' in v ? v.in.includes(r[k]) : v && typeof v === 'object' && 'OR' in v ? true : k === 'OR' ? v.some((x: any) => match(r, x)) : k === 'metric' || k === 'isActive' && false ? true : r[k] === v);
  const find = (name: string) => ({
    findUnique: async ({ where }: any) => { const k = Object.keys(where)[0]; const r = t[name].find((x: any) => x[k] === where[k]); return r ? { ...r } : null; },
    findFirst: async ({ where }: any = {}) => { const r = t[name].find((x: any) => match(x, where)); return r ? withInc(name, { ...r }) : null; },
    findMany: async ({ where }: any = {}) => t[name].filter((x: any) => match(x, where)).map((x: any) => withInc(name, { ...x })),
  });
  const withInc = (name: string, r: any) => {
    if (name === 'testingRequest') {
      r.requester = t.user.find((u: any) => u.id === r.requesterId);
      const a = t.testingAgencyProfile.find((x: any) => x.userId === r.agencyId); r.agency = a && { name: a.name, city: a.city };
    }
    return r;
  };
  const prisma: any = {
    product: find('product'), transportProfile: find('transportProfile'), user: find('user'), testingAgencyProfile: find('testingAgencyProfile'),
    crop: { findMany: async ({ where }: any) => t.crop.filter((c: any) => c.isActive && where.OR.some((o: any) => o.categorySlug === null ? c.categorySlug === null : c.categorySlug === o.categorySlug)) },
    labTestService: { findMany: async ({ where }: any) => t.labTestService.filter((s: any) => s.cropId === where.cropId && s.isActive && s.metric.status === 'APPROVED') },
    testingRequest: {
      ...find('testingRequest'),
      create: async ({ data }: any) => { const r = { id: `r${++n}`, requestSeq: n, createdAt: new Date(), ...data }; t.testingRequest.push(r); return { ...r }; },
      update: async ({ where, data }: any) => { const r = t.testingRequest.find((x: any) => x.id === where.id); Object.assign(r, data); return { ...r }; },
      updateMany: async ({ where, data }: any) => { const rs = t.testingRequest.filter((x: any) => match(x, where)); rs.forEach((r: any) => Object.assign(r, data)); return { count: rs.length }; },
    },
    testingStatusEvent: { create: async ({ data }: any) => { t.testingStatusEvent.push({ id: `e${++n}`, createdAt: new Date(Date.now() + n), ...data }); }, findMany: async ({ where }: any) => t.testingStatusEvent.filter((e: any) => e.requestId === where.requestId) },
    auditLog: { create: async ({ data }: any) => { t.auditLog.push(data); } },
    $transaction: async (fn: any) => fn(prisma),
  };
  return { prisma, t };
}

const future = () => new Date(Date.now() + 3 * 86400_000).toISOString();
const dto = (o: any = {}) => ({ productId: 'p1', cropId: 'c1', agencyId: 'lab1', metricIds: ['m1', 'm2'], sampleLocation: 'Warehouse 4, Gujranwala', preferredDate: future(), notes: 'Please bring sealed bags', ...o });

describe('Milestone 3 — seller-confirmed testing requests', () => {
  let f: ReturnType<typeof fake>; let flow: TestingFlowService; let notes: any[];
  beforeEach(() => {
    f = fake(); notes = [];
    flow = new TestingFlowService(f.prisma, { notify: async (n: any) => { notes.push(n); } } as any);
  });

  describe('buyer chooses a lab and metrics', () => {
    it('lists only labs offering the crop, with metrics but never a price', async () => {
      const o = await flow.options('p1', 'c1');
      expect(o.labs).toHaveLength(1);
      expect(o.labs[0].metrics.map((m: any) => m.name)).toEqual(['Moisture', 'Broken Grains']);
      expect(JSON.stringify(o)).not.toMatch(/price|1500/i);
    });
    it('rejects a crop that does not match the listing', async () => {
      await expect(flow.options('p1', 'nope')).rejects.toThrow(BadRequestException);
    });
  });

  describe('how the sample reaches the laboratory', () => {
    const pick = (r: any) => [r.sampleArrangedBy, r.sampleMethod, r.sampleTransporterId];
    it.each([['LAB', 'SELF'], ['LAB', 'TRANSPORT'], ['REQUESTER', 'SELF'], ['REQUESTER', 'TRANSPORT']])('records %s + %s', async (sampleArrangedBy, sampleMethod) => {
      expect(pick(await flow.create('buyer1', dto({ sampleArrangedBy, sampleMethod })))).toEqual([sampleArrangedBy, sampleMethod, null]);
    });
    it('records a preferred transporter without booking or telling them', async () => {
      const r: any = await flow.create('buyer1', dto({ sampleArrangedBy: 'REQUESTER', sampleMethod: 'TRANSPORT', sampleTransporterId: 'truck1' }));
      expect(pick(r)).toEqual(['REQUESTER', 'TRANSPORT', 'truck1']);
      expect(notes.map((x) => x.userId)).toEqual(['seller1']); // and there is no transportRequest table here to write to
    });
    it.each([
      ['a transporter with self pick-up', { sampleArrangedBy: 'REQUESTER', sampleMethod: 'SELF', sampleTransporterId: 'truck1' }],
      ['a transporter when the laboratory arranges it', { sampleArrangedBy: 'LAB', sampleMethod: 'TRANSPORT', sampleTransporterId: 'truck1' }],
      ['a transporter with no arrangement', { sampleTransporterId: 'truck1' }],
      ['half an arrangement', { sampleArrangedBy: 'REQUESTER' }],
      ['the other half', { sampleMethod: 'SELF' }],
      ['a delisted transporter', { sampleArrangedBy: 'REQUESTER', sampleMethod: 'TRANSPORT', sampleTransporterId: 'truck2' }],
      ['an unknown transporter', { sampleArrangedBy: 'REQUESTER', sampleMethod: 'TRANSPORT', sampleTransporterId: 'nobody' }],
    ])('refuses %s', async (_n, o) => {
      await expect(flow.create('buyer1', dto(o))).rejects.toThrow(BadRequestException);
      expect(f.t.testingRequest).toHaveLength(0);
    });
    it('still accepts a request from an older screen that does not ask', async () => {
      expect(pick(await flow.create('buyer1', dto())).every((x) => x == null)).toBe(true);
    });
    it('the seller sees who is responsible, before and after confirming; old requests say nothing', async () => {
      const r: any = await flow.create('buyer1', dto({ sampleArrangedBy: 'LAB', sampleMethod: 'SELF' }));
      expect((await flow.sellerGet('seller1', r.id) as any).sampleArrangement).toEqual({ arrangedBy: 'LAB', method: 'SELF', transporter: null });
      await flow.accept('seller1', r.id, { availabilityConfirmed: true });
      expect((await flow.sellerGet('seller1', r.id) as any).sampleArrangement).toMatchObject({ arrangedBy: 'LAB' });
      const old: any = await flow.create('buyer1', dto());
      expect((await flow.sellerGet('seller1', old.id) as any).sampleArrangement).toBeNull();
    });
  });

  describe('create', () => {
    it('starts AWAITING_SELLER, linked to listing/seller/buyer, snapshots metrics, fee 0, and tells the seller', async () => {
      const r: any = await flow.create('buyer1', dto());
      expect(r).toMatchObject({ status: 'AWAITING_SELLER', sellerId: 'seller1', requesterId: 'buyer1', productId: 'p1', agencyId: 'lab1', fee: 0 });
      expect(r.requestedMetrics.map((m: any) => m.name)).toEqual(['Moisture', 'Broken Grains']);
      expect(r.productSnapshot).toMatchObject({ name: 'Super Kernel Basmati', variety: 'Super Kernel', listingRef: 'p1' });
      expect(f.t.testingStatusEvent[0]).toMatchObject({ toStatus: 'AWAITING_SELLER', actorRole: 'BUYER', actorName: 'Ali Buyer' });
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ userId: 'seller1' });
      expect(notes[0].data.link).toContain('/seller');
    });
    it('is idempotent on the client key', async () => {
      const a: any = await flow.create('buyer1', dto({ clientRequestId: 'k1' }));
      const b: any = await flow.create('buyer1', dto({ clientRequestId: 'k1' }));
      expect(b.id).toBe(a.id); expect(f.t.testingRequest).toHaveLength(1);
    });
    it.each([
      ['own listing', () => flow.create('seller1', dto()), /own listing/],
      ['past date', () => flow.create('buyer1', dto({ preferredDate: '2020-01-01T00:00:00Z' })), /future/],
      ['lab not offering the metric', () => flow.create('buyer1', dto({ metricIds: ['zzz'] })), /not offered/],
      ['unknown lab', () => flow.create('buyer1', dto({ agencyId: 'lab9' })), /does not offer/],
    ])('refuses %s', async (_n, run, msg) => { await expect(run()).rejects.toThrow(msg as RegExp); });
    it('refuses an inactive listing', async () => {
      f.t.product[0].status = 'PAUSED';
      await expect(flow.create('buyer1', dto())).rejects.toThrow(NotFoundException);
    });
  });

  describe('seller response', () => {
    let id: string;
    beforeEach(async () => { id = ((await flow.create('buyer1', dto())) as any).id; notes.length = 0; });

    it('seller view never contains price, payment or quotation fields', async () => {
      f.t.testingRequest[0].fee = 7777; f.t.testingRequest[0].paymentStatus = 'PAID'; f.t.testingRequest[0].quotedPrice = 5000;
      const v = await flow.sellerGet('seller1', id);
      const json = JSON.stringify(v);
      expect(json).not.toMatch(/fee|price|quot|payment|7777|5000/i);
      expect(v).toMatchObject({ status: 'AWAITING_SELLER', buyer: { name: 'Ali Buyer' }, metrics: [{ name: 'Moisture' }, { name: 'Broken Grains' }], proposed: { location: 'Warehouse 4, Gujranwala' } });
      expect((await flow.sellerList('seller1'))).toHaveLength(1);
      expect(await flow.sellerList('someone-else')).toEqual([]);
    });
    it('another seller cannot open or answer it', async () => {
      await expect(flow.sellerGet('other', id)).rejects.toThrow(NotFoundException);
      await expect(flow.accept('other', id, { availabilityConfirmed: true })).rejects.toThrow(NotFoundException);
    });
    it('accept forwards to the lab (REQUESTED), keeps buyer proposal, applies alternatives, notifies buyer and lab, logs history', async () => {
      const alt = new Date(Date.now() + 5 * 86400_000).toISOString();
      await flow.accept('seller1', id, { availabilityConfirmed: true, location: 'Godown 2', scheduledDate: alt, availableQty: 500, note: 'Sampling after 10am' });
      const r = f.t.testingRequest[0];
      expect(r).toMatchObject({ status: 'REQUESTED', sampleLocation: 'Godown 2', proposedLocation: 'Warehouse 4, Gujranwala', sellerAvailableQty: 500 });
      expect(new Date(r.scheduledDate).toISOString()).toBe(alt);
      expect(r.forwardedAt).toBeInstanceOf(Date);
      expect(notes.map((x) => x.userId).sort()).toEqual(['buyer1', 'lab1']);
      expect(notes.find((x) => x.userId === 'buyer1').body).toMatch(/different location/);
      expect(f.t.testingStatusEvent.map((e: any) => e.toStatus)).toEqual(['AWAITING_SELLER', 'REQUESTED']);
      expect(f.t.testingStatusEvent[1]).toMatchObject({ fromStatus: 'AWAITING_SELLER', actorRole: 'SELLER', actorName: 'Sam Seller' });
    });
    it('accept without confirming availability is refused, and nothing is forwarded', async () => {
      await expect(flow.accept('seller1', id, { availabilityConfirmed: false })).rejects.toThrow(/available/);
      expect(f.t.testingRequest[0].status).toBe('AWAITING_SELLER');
      expect(notes).toHaveLength(0);
    });
    it('accept is refused when the listing is no longer active', async () => {
      f.t.product[0].status = 'SOLD';
      await expect(flow.accept('seller1', id, { availabilityConfirmed: true })).rejects.toThrow(/no longer active/);
    });
    it('reject needs a reason, notifies only the buyer, and the lab is never told', async () => {
      await expect(flow.reject('seller1', id, { reason: ' ' })).rejects.toThrow(BadRequestException);
      await flow.reject('seller1', id, { reason: 'Stock already sold' });
      expect(f.t.testingRequest[0]).toMatchObject({ status: 'SELLER_REJECTED', sellerRejectReason: 'Stock already sold' });
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ userId: 'buyer1' });
      expect(notes[0].body).toContain('Stock already sold');
    });
    it('a request can be answered only once', async () => {
      await flow.reject('seller1', id, { reason: 'No stock' });
      await expect(flow.accept('seller1', id, { availabilityConfirmed: true })).rejects.toThrow(/already been answered/);
      await expect(flow.reject('seller1', id, { reason: 'again' })).rejects.toThrow(/already been answered/);
    });
  });

  describe('buyer cancel and history visibility', () => {
    let id: string;
    beforeEach(async () => { id = ((await flow.create('buyer1', dto())) as any).id; });
    it('buyer can cancel only while awaiting the seller; the seller is told', async () => {
      notes.length = 0;
      await flow.cancelByBuyer('buyer1', id, 'Changed my mind');
      expect(f.t.testingRequest[0].status).toBe('CANCELLED');
      expect(notes[0]).toMatchObject({ userId: 'seller1' });
      await expect(flow.cancelByBuyer('buyer1', id)).rejects.toThrow(/awaiting the seller/);
      await expect(flow.cancelByBuyer('intruder', id)).rejects.toThrow(NotFoundException);
    });
    it('history: buyer sees all steps, lab sees nothing before forwarding, strangers are refused', async () => {
      expect((await flow.history(id, 'buyer1', 'BUYER')).map((e: any) => e.to)).toEqual(['AWAITING_SELLER']);
      expect(await flow.history(id, 'lab1', 'TESTING_AGENCY')).toEqual([]);
      await expect(flow.history(id, 'intruder', 'SELLER')).rejects.toThrow(ForbiddenException);
      await flow.accept('seller1', id, { availabilityConfirmed: true });
      const labView = await flow.history(id, 'lab1', 'TESTING_AGENCY');
      expect(labView.map((e: any) => e.to)).toEqual(['REQUESTED']);
      expect((await flow.history(id, 'buyer1', 'BUYER')).map((e: any) => e.to)).toEqual(['AWAITING_SELLER', 'REQUESTED']);
      expect((await flow.history(id, 'admin', 'ADMIN'))).toHaveLength(2);
    });
  });
});

describe('Milestone 3 — laboratory cannot see or act on unconfirmed requests', () => {
  it('agency request lists exclude AWAITING_SELLER / SELLER_REJECTED', async () => {
    const calls: any[] = [];
    const prisma: any = { testingRequest: { findMany: async (a: any) => { calls.push(a); return []; } } };
    const svc = new TestingService(prisma, {} as any, {} as any);
    await svc.getMyRequests('lab1', 'agency');
    expect(calls[0].where.status.notIn).toEqual(['AWAITING_SELLER', 'SELLER_REJECTED']);
    await svc.getMyRequests('buyer1', 'requester');
    expect(calls[1].where).toEqual({ requesterId: 'buyer1' });
  });
  it.each(['AWAITING_SELLER', 'SELLER_REJECTED'])('lab status change / report on a %s request is a 404', async (status) => {
    const prisma: any = { testingRequest: { findUnique: async () => ({ id: 'r', requesterId: 'b', agencyId: 'lab1', status }) } };
    const svc = new TestingService(prisma, {} as any, {} as any);
    await expect(svc.updateStatus('r', 'lab1', 'ASSIGNED' as any)).rejects.toThrow(NotFoundException);
    await expect(svc.submitReport('r', 'lab1', { reportUrl: 'x' } as any)).rejects.toThrow(NotFoundException);
    await expect(svc.uploadReportFile('r', 'lab1', { filename: 'f' })).rejects.toThrow(NotFoundException);
  });
});
