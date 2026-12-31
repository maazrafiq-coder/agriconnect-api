import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TestingResultsService, resultsComplete } from './testing-results.service';
import { TestingService } from './testing.service';
import { TestingFlowService } from './testing-flow.service';
import { OrdersService } from '../offers/offers.service';
import { sellerSafeEvents } from './testing-status.util';

function fake() {
  let n = 0;
  const t: any = { testingReport: [] as any[], testingRequest: [] as any[], testingStatusEvent: [] as any[], auditLog: [] as any[], testingAgencyProfile: [{ userId: 'lab1', name: 'Lab One', city: 'Lahore' }], user: [{ id: 'buyer1', profile: { fullName: 'Ali' } }] };
  const m = (r: any, w: any = {}): boolean => Object.entries(w).every(([k, v]: any) => (v && typeof v === 'object' && 'in' in v ? v.in.includes(r[k]) : v && typeof v === 'object' && 'notIn' in v ? !v.notIn.includes(r[k]) : r[k] === v));
  const coll = (name: string) => ({
    findUnique: async ({ where }: any) => { const k = Object.keys(where)[0]; const r = t[name].find((x: any) => x[k] === where[k]); return r ? { ...r } : null; },
    findFirst: async ({ where }: any = {}) => { const r = t[name].find((x: any) => m(x, where)); return r ? { ...r, requester: t.user[0], agency: { name: 'Lab One', city: 'Lahore' } } : null; },
    findMany: async ({ where }: any = {}) => t[name].filter((x: any) => m(x, where)).map((x: any) => ({ ...x })),
    create: async ({ data }: any) => { t[name].push({ id: `${name}${++n}`, createdAt: new Date(Date.now() + n), ...data }); },
    update: async ({ where, data }: any) => { const r = t[name].find((x: any) => x.id === where.id); Object.assign(r, data); return { ...r }; },
    updateMany: async ({ where, data }: any) => { const rs = t[name].filter((x: any) => m(x, where)); rs.forEach((r: any) => Object.assign(r, data)); return { count: rs.length }; },
  });
  const prisma: any = { $transaction: async (fn: any) => fn(prisma), labInvoice: { updateMany: async () => ({ count: 0 }) }, testingReport: coll('testingReport'), testingRequest: coll('testingRequest'), testingStatusEvent: coll('testingStatusEvent'), auditLog: coll('auditLog'), testingAgencyProfile: coll('testingAgencyProfile'), user: coll('user') };
  return { prisma, t };
}
const METRICS = [{ id: 'm1', name: 'Moisture', unit: '%', valueType: 'QUANTITATIVE' }, { id: 'm2', name: 'Colour', unit: null, valueType: 'QUALITATIVE' }];
const base = (o: any = {}) => ({ id: 'r1', requestNumber: 'TST-1', requesterId: 'buyer1', agencyId: 'lab1', sellerId: 'seller1', status: 'IN_PROGRESS', fee: 2400, requestedMetrics: METRICS,
  productSnapshot: { name: 'Basmati' }, shareResultsWithSeller: false, results: null, reportFileKey: 'k.pdf', reportFileName: 'R.pdf', completedAt: null, ...o });
const all = [{ metricId: 'm1', value: '12.5' }, { metricId: 'm2', value: 'White', remark: 'uniform' }];

describe('Milestone 4B — results, sharing and lab audit trail', () => {
  let f: ReturnType<typeof fake>; let svc: TestingResultsService; let notes: any[]; let ts: TestingService;
  beforeEach(() => {
    f = fake(); notes = []; f.t.testingRequest.push(base());
    const notifier = { notify: async (x: any) => { notes.push(x); } } as any;
    svc = new TestingResultsService(f.prisma, notifier);
    ts = new TestingService(f.prisma, notifier, { getPresignedUrl: async () => 'https://signed' } as any);
  });

  describe('lab saves results', () => {
    it('stores a snapshot per test and logs it in the trail', async () => {
      const r = await svc.save('lab1', 'r1', { results: all } as any);
      expect(r.complete).toBe(true);
      expect(f.t.testingRequest[0].results[0]).toMatchObject({ metricId: 'm1', name: 'Moisture', unit: '%', value: '12.5' });
      expect(f.t.testingStatusEvent.at(-1)).toMatchObject({ actorRole: 'LAB', actorName: 'Lab One', fromStatus: 'IN_PROGRESS', toStatus: 'IN_PROGRESS' });
      expect(f.t.auditLog.length).toBe(1);
    });
    it('allows partial saves (incomplete) and overwriting', async () => {
      expect((await svc.save('lab1', 'r1', { results: [all[0]] } as any)).complete).toBe(false);
      expect((await svc.save('lab1', 'r1', { results: all } as any)).complete).toBe(true);
    });
    it.each([
      ['an unrequested test', [{ metricId: 'zz', value: '1' }]],
      ['a duplicate', [all[0], all[0]]],
      ['an empty value', [{ metricId: 'm1', value: ' ' }]],
      ['a non-numeric quantitative value', [{ metricId: 'm1', value: 'abc' }]],
    ])('refuses %s', async (_n, results) => { await expect(svc.save('lab1', 'r1', { results } as any)).rejects.toThrow(BadRequestException); });
    it('only in the testing stage, only by the owning lab', async () => {
      await expect(svc.save('lab2', 'r1', { results: all } as any)).rejects.toThrow(NotFoundException);
      f.t.testingRequest[0].status = 'ASSIGNED';
      await expect(svc.save('lab1', 'r1', { results: all } as any)).rejects.toThrow(BadRequestException);
      f.t.testingRequest[0].status = 'COMPLETED';
      await expect(svc.save('lab1', 'r1', { results: all } as any)).rejects.toThrow(BadRequestException);
    });
  });

  describe('report submission (quote-flow requests)', () => {
    it('needs a result for every test', async () => {
      await svc.save('lab1', 'r1', { results: [all[0]] } as any);
      await expect(ts.submitReport('r1', 'lab1', {})).rejects.toThrow(/every requested test/);
    });
    it('needs the testing stage', async () => {
      f.t.testingRequest[0].status = 'ASSIGNED';
      await expect(ts.submitReport('r1', 'lab1', {})).rejects.toThrow(/In progress/);
    });
    it('completes, logs lab-attributed history and stays silent to the seller when not shared', async () => {
      await svc.save('lab1', 'r1', { results: all } as any);
      await ts.submitReport('r1', 'lab1', {});
      expect(f.t.testingRequest[0].status).toBe('COMPLETED');
      expect(f.t.testingStatusEvent.at(-1)).toMatchObject({ toStatus: 'COMPLETED', actorName: 'Lab One' });
      expect(notes.map((x) => x.userId)).toEqual(['buyer1']);
    });
    it('tells the seller too when the buyer opted in', async () => {
      f.t.testingRequest[0].shareResultsWithSeller = true;
      await svc.save('lab1', 'r1', { results: all } as any);
      await ts.submitReport('r1', 'lab1', {});
      expect(notes.map((x) => x.userId).sort()).toEqual(['buyer1', 'seller1']);
    });
    it('the legacy (no seller step) path is unchanged', async () => {
      f.t.testingRequest[0] = base({ sellerId: null, requestedMetrics: null, status: 'ASSIGNED' });
      await expect(ts.submitReport('r1', 'lab1', {})).resolves.toBeDefined();
    });
  });

  describe('buyer opt-in sharing', () => {
    it('defaults to off; toggling is recorded, audited and visible to the seller trail', async () => {
      expect(f.t.testingRequest[0].shareResultsWithSeller).toBe(false);
      await svc.setShare('buyer1', 'r1', true);
      expect(f.t.testingRequest[0]).toMatchObject({ shareResultsWithSeller: true });
      expect(f.t.testingStatusEvent.at(-1).attachments).toEqual({ visibleToSeller: true });
      await svc.setShare('buyer1', 'r1', false);
      expect(f.t.testingRequest[0].shareResultsWithSeller).toBe(false);
    });
    it('only the requesting buyer; closed requests refuse', async () => {
      await expect(svc.setShare('someone', 'r1', true)).rejects.toThrow(NotFoundException);
      f.t.testingRequest[0].status = 'CANCELLED';
      await expect(svc.setShare('buyer1', 'r1', true)).rejects.toThrow(BadRequestException);
    });
    it('sharing after completion notifies the seller', async () => {
      f.t.testingRequest[0].status = 'COMPLETED';
      await svc.setShare('buyer1', 'r1', true);
      expect(notes.map((x) => x.userId)).toEqual(['seller1']);
    });
  });

  describe('seller visibility', () => {
    const flow = () => new TestingFlowService(f.prisma, { notify: async () => {} } as any);
    const done = (o: any = {}) => { f.t.testingRequest[0] = base({ status: 'COMPLETED', completedAt: new Date(), results: all.map((a, i) => ({ ...METRICS[i], ...a })), ...o }); };
    beforeEach(() => { f.prisma.testingRequest.findFirst = async ({ where }: any) => { const r = f.t.testingRequest.find((x: any) => x.id === where.id && x.sellerId === where.sellerId); return r ? { ...r, requester: f.t.user[0], agency: { name: 'Lab One', city: 'Lahore' } } : null; }; });
    it('no results while the buyer has not shared', async () => {
      done();
      const v: any = await flow().sellerGet('seller1', 'r1');
      expect(v.results).toBeNull();
      expect(JSON.stringify(v)).not.toMatch(/12\.5|White/);
    });
    it('results (no fee/quote/notes) once shared and completed', async () => {
      done({ shareResultsWithSeller: true, reportData: { notes: 'internal Rs 900' } });
      const v: any = await flow().sellerGet('seller1', 'r1');
      expect(v.results.metrics).toEqual([{ name: 'Moisture', unit: '%', value: '12.5', remark: null }, { name: 'Colour', unit: null, value: 'White', remark: 'uniform' }]);
      expect(JSON.stringify(v)).not.toMatch(/fee|quote|price|2400|internal|reportData/i);
    });
    it('shared but not yet completed shows nothing', async () => {
      f.t.testingRequest[0].shareResultsWithSeller = true;
      expect(((await flow().sellerGet('seller1', 'r1')) as any).results).toBeNull();
    });
    it('report file: seller only after opt-in + completion', async () => {
      done();
      await expect(ts.getReportFile('r1', 'seller1', 'FARMER')).rejects.toThrow(NotFoundException);
      f.t.testingRequest[0].shareResultsWithSeller = true;
      await expect(ts.getReportFile('r1', 'seller1', 'FARMER')).resolves.toMatchObject({ url: 'https://signed' });
      f.t.testingRequest[0].status = 'IN_PROGRESS';
      await expect(ts.getReportFile('r1', 'seller1', 'FARMER')).rejects.toThrow(NotFoundException);
    });
    it('seller trail hides lab-internal entries but keeps the buyer\'s sharing choice', () => {
      const rows = sellerSafeEvents([
        { fromStatus: 'IN_PROGRESS', toStatus: 'IN_PROGRESS', comment: 'Results saved (2 of 2 tests)' },
        { fromStatus: 'IN_PROGRESS', toStatus: 'IN_PROGRESS', comment: 'Report file attached' },
        { fromStatus: 'IN_PROGRESS', toStatus: 'IN_PROGRESS', comment: 'Buyer chose to share', attachments: { visibleToSeller: true } },
        { fromStatus: 'IN_PROGRESS', toStatus: 'COMPLETED', comment: 'Report submitted' },
      ] as any);
      expect(rows.map((r: any) => r.comment)).toEqual(['Buyer chose to share', 'Report submitted']);
    });
  });

  describe('a draft report stays private to the laboratory', () => {
    const draft = { results: [{ metricId: 'm1', value: '12.5' }], reportData: { notes: 'draft note' }, resultsSavedAt: new Date(), reportUrl: 'https://draft.example' };
    const secret = /12\.5|k\.pdf|R\.pdf|draft/;
    it('the buyer list carries no results, notes or file until the report is submitted', async () => {
      Object.assign(f.t.testingRequest[0], draft);
      expect(JSON.stringify(await ts.getMyRequests('buyer1', 'requester'))).not.toMatch(secret);
      expect(JSON.stringify(await ts.getMyRequests('lab1', 'agency'))).toMatch(secret);
      f.t.testingRequest[0].status = 'COMPLETED';
      expect(JSON.stringify(await ts.getMyRequests('buyer1', 'requester'))).toMatch(/12\.5/);
    });
    it('nor do the buyer\'s order details', async () => {
      const order = { id: 'o1', buyerId: 'buyer1', sellerId: 'seller1', testingRequests: [base(draft)] };
      const orders = new OrdersService({ order: { findUnique: async () => ({ ...order }) } } as any, {} as any);
      expect(JSON.stringify(await orders.findOne('o1', 'buyer1'))).not.toMatch(secret);
    });
    it('nor does the reply when the buyer changes the status', async () => {
      Object.assign(f.t.testingRequest[0], draft, { status: 'ASSIGNED' });
      expect(JSON.stringify(await ts.updateStatus('r1', 'buyer1', 'CANCELLED' as any))).not.toMatch(secret);
    });
  });

  it('resultsComplete requires every requested test to have a value', () => {
    expect(resultsComplete({ requestedMetrics: METRICS, results: [{ metricId: 'm1', value: '1' }] })).toBe(false);
    expect(resultsComplete({ requestedMetrics: METRICS, results: all })).toBe(true);
    expect(resultsComplete({ requestedMetrics: null, results: all })).toBe(false);
  });

  describe('lab status changes carry the lab name and optional note', () => {
    it('is recorded in the trail', async () => {
      f.t.testingRequest[0].status = 'ASSIGNED';
      await ts.updateStatus('r1', 'lab1', 'SAMPLE_COLLECTED' as any, 'Sampled 2 kg from 3 bags');
      expect(f.t.testingStatusEvent.at(-1)).toMatchObject({ fromStatus: 'ASSIGNED', toStatus: 'SAMPLE_COLLECTED', actorName: 'Lab One', comment: 'Sampled 2 kg from 3 bags' });
    });
  });
});
