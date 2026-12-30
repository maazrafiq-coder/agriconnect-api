import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { TestingReportService } from './testing-report.service';
import { TestingService } from './testing.service';

const METRICS = [{ id: 'm1', name: 'Moisture', unit: '%', valueType: 'QUANTITATIVE' }, { id: 'm2', name: 'Colour', unit: null, valueType: 'QUALITATIVE' }];
const ROWS = [{ metricId: 'm1', name: 'Moisture', unit: '%', valueType: 'QUANTITATIVE', value: '12.5', remark: null }, { metricId: 'm2', name: 'Colour', unit: null, valueType: 'QUALITATIVE', value: 'White', remark: 'uniform' }];

function setup(o: any = {}) {
  const lab = { userId: 'lab1', name: 'Lab One', city: 'Lahore', province: 'Punjab', accreditations: ['ISO 17025'] };
  const t: any = {
    req: { id: 'r1', requestNumber: 'TST-1', requesterId: 'buyer1', agencyId: 'lab1', sellerId: 'seller1', status: 'IN_PROGRESS', requestedMetrics: METRICS, results: ROWS, reportData: null, reportUrl: null, reportFileKey: 'lab-reports/v1.pdf', reportFileName: 'V1.pdf', shareResultsWithSeller: false, completedAt: null, ...o },
    reports: [] as any[], events: [] as any[], notes: [] as any[], deleted: [] as string[],
  };
  const plain = (d: any) => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined).map(([k, v]: any) => [k, v && v.constructor?.name === 'DbNull' ? null : v]));
  const prisma: any = {
    $transaction: async (fn: any) => { const before = { req: { ...t.req }, reports: [...t.reports] }; try { return await fn(prisma); } catch (e) { Object.assign(t, before); throw e; } },
    $queryRaw: async () => [],
    testingAgencyProfile: { findUnique: async ({ where }: any) => (where.userId === 'lab1' ? { ...lab } : null) },
    testingRequest: {
      findUnique: async ({ where }: any) => (where.id === 'r1' ? { ...t.req } : null),
      update: async ({ where, data }: any) => { if (where.status && where.status !== t.req.status) throw Object.assign(new Error('gone'), { code: 'P2025' }); Object.assign(t.req, plain(data)); return { ...t.req }; },
    },
    testingReport: {
      findMany: async () => [...t.reports].sort((a, b) => b.version - a.version),
      findFirst: async () => [...t.reports].sort((a, b) => b.version - a.version)[0] ?? null,
      create: async ({ data }: any) => { const r = JSON.parse(JSON.stringify(plain(data))); t.reports.push(r); return r; },
    },
    testingStatusEvent: { create: async ({ data }: any) => { t.events.push(data); } },
    auditLog: { create: async () => undefined },
  };
  const notifier: any = { notify: async (x: any) => { t.notes.push(x); } };
  const storage: any = { getPresignedUrl: async (k: string) => `https://signed/${k}`, deleteObject: async (k: string) => { t.deleted.push(k); } };
  return { t, lab, prisma, ts: new TestingService(prisma, notifier, storage), svc: new TestingReportService(prisma, notifier, storage) };
}
const form = (o: any = {}) => ({ data: JSON.stringify({ baseVersion: 1, reason: 'Moisture was mistyped', results: [{ metricId: 'm1', value: '13.1' }, { metricId: 'm2', value: 'White' }], notes: 'Retested', keepFile: true, ...o }) });

describe('Permanent, versioned laboratory reports', () => {
  it('submitting stores version 1 with results, units, remarks, notes, file, date and laboratory details', async () => {
    const { t, ts, svc } = setup();
    await ts.submitReport('r1', 'lab1', { reportData: { notes: 'Good sample' } });
    const [v1] = await svc.list('r1', 'buyer1', 'BUYER');
    expect(v1).toMatchObject({ version: 1, isCurrent: true, amendmentReason: null, notes: 'Good sample', hasFile: true, fileName: 'V1.pdf', results: ROWS, lab: { name: 'Lab One', city: 'Lahore', province: 'Punjab', accreditations: ['ISO 17025'] } });
    expect(new Date(v1.submittedAt).getTime()).toBe(new Date(t.req.completedAt).getTime());
    expect(JSON.stringify(v1)).not.toMatch(/lab-reports\//); // storage keys stay on the server
  });

  it('if version 1 cannot be stored, the request is not completed', async () => {
    const { t, ts, prisma } = setup();
    prisma.testingReport.create = async () => { throw new Error('db down'); };
    await expect(ts.submitReport('r1', 'lab1', {})).rejects.toThrow('db down');
    expect(t.req.status).toBe('IN_PROGRESS'); expect(t.notes).toEqual([]);
  });

  it('a second submission, or a file arriving after submission, is refused', async () => {
    const { t, ts, prisma } = setup();
    const stale = { ...t.req };
    await ts.submitReport('r1', 'lab1', {});
    prisma.testingRequest.findUnique = async () => stale; // both callers had read the request while it was still open
    await expect(ts.submitReport('r1', 'lab1', {})).rejects.toThrow(/changed/);
    await expect(ts.uploadReportFile('r1', 'lab1', { filename: 'late.pdf' })).rejects.toThrow(/changed/);
    expect(t.reports).toHaveLength(1); expect(t.req.reportFileKey).toBe('lab-reports/v1.pdf');
  });

  it('a correction adds version 2 and leaves version 1 exactly as it was submitted', async () => {
    const { t, lab, ts, svc } = setup();
    await ts.submitReport('r1', 'lab1', { reportData: { notes: 'Good sample' } });
    const before = JSON.stringify(t.reports[0]); lab.name = 'Lab One (renamed)'; t.notes.length = 0;
    const list = await svc.amend('lab1', 'r1', form(), { filename: 'lab-reports/v2.pdf', originalname: 'V2.pdf' });
    expect(list.map((v) => [v.version, v.isCurrent, v.amendmentReason, v.fileName, v.results[0].value, v.notes, v.lab.name])).toEqual([
      [2, true, 'Moisture was mistyped', 'V2.pdf', '13.1', 'Retested', 'Lab One (renamed)'],
      [1, false, null, 'V1.pdf', '12.5', 'Good sample', 'Lab One'],
    ]);
    expect(JSON.stringify(t.reports[0])).toBe(before);
    // existing screens read the request itself: they get the latest version
    expect(t.req).toMatchObject({ status: 'COMPLETED', reportFileKey: 'lab-reports/v2.pdf', reportData: { notes: 'Retested' } });
    expect(t.req.results[0].value).toBe('13.1');
    expect(t.events.at(-1)).toMatchObject({ fromStatus: 'COMPLETED', toStatus: 'COMPLETED', actorRole: 'LAB' });
    expect(t.notes.map((n: any) => n.userId)).toEqual(['buyer1']);
    expect((await svc.file('r1', 1, 'buyer1', 'BUYER')).url).toContain('v1.pdf');
    expect((await svc.file('r1', 2, 'lab1', 'TESTING_AGENCY')).url).toContain('v2.pdf');
    await expect(svc.file('r1', 3, 'buyer1', 'BUYER')).rejects.toThrow(NotFoundException);
  });

  it('keeps the current file only when asked to, and tells the seller only when the buyer shares', async () => {
    const a = setup({ shareResultsWithSeller: true }); await a.ts.submitReport('r1', 'lab1', {}); a.t.notes.length = 0;
    expect((await a.svc.amend('lab1', 'r1', form()))[0].fileName).toBe('V1.pdf');
    expect(a.t.notes.map((n: any) => n.userId)).toEqual(['buyer1', 'seller1']);
    expect(JSON.stringify(a.t.notes[1])).not.toMatch(/mistyped/);
    const b = setup(); await b.ts.submitReport('r1', 'lab1', {});
    expect((await b.svc.amend('lab1', 'r1', form({ keepFile: false })))[0].hasFile).toBe(false);
  });

  it('a double click or an outdated screen cannot add another version', async () => {
    const { t, ts, svc } = setup(); await ts.submitReport('r1', 'lab1', {});
    await svc.amend('lab1', 'r1', form());
    await expect(svc.amend('lab1', 'r1', form(), { filename: 'lab-reports/dup.pdf' })).rejects.toThrow(ConflictException);
    expect(t.reports).toHaveLength(2);
    expect(t.deleted).toEqual(['lab-reports/dup.pdf']); // only the refused upload, never a stored version
  });

  it.each([
    ['no reason', { reason: ' ' }], ['a missing result', { results: [{ metricId: 'm1', value: '1' }] }],
    ['a non-numeric value', { results: [{ metricId: 'm1', value: 'x' }, { metricId: 'm2', value: 'White' }] }],
    ['an unsafe link', { reportUrl: 'javascript:alert(1)' }], ['no base version', { baseVersion: undefined }],
  ])('refuses a correction with %s', async (_n, o) => {
    const { t, ts, svc } = setup(); await ts.submitReport('r1', 'lab1', {});
    await expect(svc.amend('lab1', 'r1', form(o))).rejects.toThrow(BadRequestException);
    expect(t.reports).toHaveLength(1);
  });
  it('refuses unreadable data, a draft, and another laboratory', async () => {
    const { ts, svc } = setup();
    await expect(svc.amend('lab1', 'r1', form())).rejects.toThrow(/submitted report/);
    await ts.submitReport('r1', 'lab1', {});
    await expect(svc.amend('lab1', 'r1', { data: '{' })).rejects.toThrow(BadRequestException);
    await expect(svc.amend('lab2', 'r1', form())).rejects.toThrow(NotFoundException);
  });
  it('refuses an unsafe link at submission too', async () => {
    await expect(setup().ts.submitReport('r1', 'lab1', { reportUrl: 'javascript:alert(1)' })).rejects.toThrow(/http/);
  });

  it('requester, issuing lab and staff can read it; the seller, other buyers and other labs get a 404', async () => {
    const { ts, svc } = setup({ shareResultsWithSeller: true }); await ts.submitReport('r1', 'lab1', {});
    for (const [u, role] of [['buyer1', 'BUYER'], ['lab1', 'TESTING_AGENCY'], ['x', 'ADMIN'], ['x', 'MODERATOR']]) expect(await svc.list('r1', u, role)).toHaveLength(1);
    for (const [u, role] of [['seller1', 'FARMER'], ['buyer2', 'BUYER'], ['lab2', 'TESTING_AGENCY']]) {
      await expect(svc.list('r1', u, role)).rejects.toThrow(NotFoundException);
      await expect(svc.file('r1', 1, u, role)).rejects.toThrow(NotFoundException);
    }
  });
  it('lists nothing while the report is a draft', async () => { expect(await setup().svc.list('r1', 'buyer1', 'BUYER')).toEqual([]); });

  it('a completed request without a stored version still shows its report, and keeps it when corrected', async () => {
    const { t, svc } = setup({ status: 'COMPLETED', completedAt: new Date('2026-12-01') });
    expect((await svc.list('r1', 'buyer1', 'BUYER')).map((v) => [v.version, v.results[0].value])).toEqual([[1, '12.5']]);
    await svc.amend('lab1', 'r1', form());
    expect(t.reports.map((v: any) => [v.version, v.results[0].value])).toEqual([[1, '12.5'], [2, '13.1']]);
  });
});
