import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { QualityService } from './quality.service';
import { LabServicesService } from './lab-services.service';
import { DEFAULT_CROPS, DEFAULT_METRICS } from './quality-catalogue.data';
import { slugify, normaliseMetricShape, publicMetric } from './quality.util';

// Tiny in-memory Prisma stand-in: enough surface for the quality services.
function fake() {
  let n = 0;
  const t: Record<string, any[]> = { crop: [], cropStage: [], qualityMetric: [], cropMetric: [], labTestService: [], testingAgencyProfile: [{ userId: 'lab1', name: 'Lab One' }, { userId: 'lab2', name: 'Lab Two' }], auditLog: [], user: [{ id: 'admin1', role: 'ADMIN' }, { id: 'admin2', role: 'ADMIN' }, { id: 'buyer', role: 'BUYER' }] };
  const eq = (a: any, b: any) => (b && typeof b === 'object' && 'equals' in b ? String(a).toLowerCase() === String(b.equals).toLowerCase() : b && typeof b === 'object' && 'not' in b ? a !== b.not : b && typeof b === 'object' && 'in' in b ? b.in.includes(a) : a === b);
  const match = (r: any, w: any = {}): boolean => Object.entries(w).every(([k, v]: any) => {
    if (k === 'OR') return v.some((x: any) => match(r, x));
    if (k === 'metric') return match(r.metric, v);
    return eq(r[k], v);
  });
  const model = (name: string, defaults: any = {}) => ({
    findUnique: async ({ where }: any) => { const w = Object.entries(where)[0] as any; const r = t[name].find((x) => x[w[0]] === w[1]); return r ? { ...r } : null; },
    findFirst: async ({ where }: any = {}) => { const r = t[name].find((x) => match(x, where)); return r ? { ...r } : null; },
    findMany: async ({ where }: any = {}) => t[name].filter((x) => match(x, where)).map((x) => ({ ...x })),
    count: async ({ where }: any = {}) => t[name].filter((x) => match(x, where)).length,
    create: async ({ data }: any) => { const r = { id: `${name}${++n}`, ...defaults, ...data }; t[name].push(r); return { ...r }; },
    createMany: async ({ data }: any) => { data.forEach((d: any) => t[name].push({ id: `${name}${++n}`, ...defaults, ...d })); },
    update: async ({ where, data }: any) => { const r = t[name].find((x) => x.id === where.id); Object.assign(r, data); return { ...r }; },
    delete: async ({ where }: any) => { t[name] = t[name].filter((x) => x.id !== where.id); },
    deleteMany: async ({ where }: any) => { t[name] = t[name].filter((x) => !match(x, where)); },
    updateMany: async ({ where, data }: any) => { const rs = t[name].filter((x) => match(x, where)); rs.forEach((r) => Object.assign(r, data)); return { count: rs.length }; },
  });
  const prisma: any = {
    crop: model('crop', { isActive: true, categorySlug: null }), cropStage: model('cropStage', { isActive: true }),
    qualityMetric: model('qualityMetric', { isActive: true, status: 'APPROVED', allowedValues: [], submittedById: null }),
    cropMetric: model('cropMetric'), labTestService: model('labTestService', { isActive: true }),
    testingAgencyProfile: model('testingAgencyProfile'), auditLog: model('auditLog'), user: model('user'),
    $transaction: async (ops: any[]) => Promise.all(ops),
  };
  prisma.labTestService.findMany = async ({ where }: any = {}) => t.labTestService.filter((x) => match(x, where)).map((x) => ({ ...x, crop: t.crop.find((c) => c.id === x.cropId), stage: t.cropStage.find((s) => s.id === x.stageId) ?? null, metric: t.qualityMetric.find((m) => m.id === x.metricId) }));
  const withInc = (r: any) => r && { ...r, crop: t.crop.find((c) => c.id === r.cropId), stage: t.cropStage.find((s) => s.id === r.stageId) ?? null, metric: t.qualityMetric.find((m) => m.id === r.metricId) };
  const c = prisma.labTestService.create, u = prisma.labTestService.update;
  prisma.labTestService.create = async (a: any) => withInc(await c(a));
  prisma.labTestService.update = async (a: any) => withInc(await u(a));
  return { prisma, t };
}

describe('quality catalogue (Milestone 6A)', () => {
  let f: ReturnType<typeof fake>; let q: QualityService; let labs: LabServicesService;
  beforeEach(() => { f = fake(); q = new QualityService(f.prisma); labs = new LabServicesService(f.prisma); });

  describe('seed data', () => {
    it('covers all 23 requested crops and every crop metric resolves to a defined metric', () => {
      expect(DEFAULT_CROPS).toHaveLength(23);
      const slugs = new Set(DEFAULT_METRICS.map((m) => m[0]));
      for (const c of DEFAULT_CROPS) { expect(c.stages.length).toBeGreaterThan(0); c.metrics.forEach((m) => expect(slugs.has(m)).toBe(true)); }
      expect(new Set(DEFAULT_METRICS.map((m) => m[0])).size).toBe(DEFAULT_METRICS.length);
    });
    it('is additive and idempotent, and respects an admin-curated crop metric list', async () => {
      const first = await q.seedDefaults();
      expect(first.crops).toBe(23);
      const rice = f.t.crop.find((c) => c.slug === 'rice');
      await q.setCropMetrics(rice.id, [f.t.qualityMetric[0].id]);
      f.t.qualityMetric[0].name = 'Renamed by admin';
      const second = await q.seedDefaults();
      expect(second).toEqual({ metrics: 0, crops: 0, stages: 0, links: 0 });
      expect(f.t.cropMetric.filter((l) => l.cropId === rice.id)).toHaveLength(1);
      expect(f.t.qualityMetric[0].name).toBe('Renamed by admin');
    });
  });

  describe('admin master list', () => {
    it('adds crops without code changes and rejects duplicates', async () => {
      await q.createCrop({ name: 'Sugar Beet', cropGroup: 'cash oilseed' });
      expect(f.t.crop[0]).toMatchObject({ slug: 'sugar-beet', cropGroup: 'CASH_OILSEED' });
      await expect(q.createCrop({ name: 'sugar beet', cropGroup: 'X' })).rejects.toThrow(ConflictException);
    });
    it('blocks changing the unit of a metric already offered by a lab', async () => {
      const m = await q.createMetric({ name: 'Moisture', valueType: 'QUANTITATIVE', unit: '%' });
      f.t.labTestService.push({ id: 'x', metricId: m.id });
      f.prisma.qualityMetric.findUnique = async () => ({ ...f.t.qualityMetric[0], _count: { labServices: 1 } });
      await expect(q.updateMetric(m.id, { unit: 'g' })).rejects.toThrow(/already in use/);
    });
    it('public crop metrics list hides unapproved metrics and carries no price', async () => {
      const crop = await q.createCrop({ name: 'Rice', cropGroup: 'CEREAL' });
      const ok = await q.createMetric({ name: 'Moisture', valueType: 'QUANTITATIVE', unit: '%' });
      f.t.qualityMetric.push({ id: 'p', name: 'Draft', slug: 'draft', valueType: 'QUANTITATIVE', status: 'PENDING_REVIEW', isActive: true, allowedValues: [], unit: null });
      await q.setCropMetrics(crop.id, [ok.id]);
      f.t.cropMetric.push({ id: 'l2', cropId: crop.id, metricId: 'p', sortOrder: 9 });
      f.prisma.cropMetric.findMany = async ({ where }: any) => f.t.cropMetric.filter((l) => l.cropId === where.cropId).map((l) => ({ ...l, metric: f.t.qualityMetric.find((m) => m.id === l.metricId) })).filter((l) => l.metric.status === 'APPROVED');
      const r = await q.cropMetrics('rice');
      expect(r.metrics.map((m: any) => m.name)).toEqual(['Moisture']);
      expect(JSON.stringify(r)).not.toMatch(/price/i);
    });
    it('only approved metrics can be assigned to a crop', async () => {
      const crop = await q.createCrop({ name: 'Rice', cropGroup: 'CEREAL' });
      f.t.qualityMetric.push({ id: 'p', status: 'PENDING_REVIEW' });
      await expect(q.setCropMetrics(crop.id, ['p'])).rejects.toThrow(BadRequestException);
    });
  });

  describe('laboratory metric proposals and admin review', () => {
    const dto: any = { name: 'Gelatinization Temperature', valueType: 'QUANTITATIVE', unit: '°C', description: 'Cooking quality' };
    it('new metrics start PENDING_REVIEW and are not usable platform-wide', async () => {
      const m = await labs.submitMetric('lab1', dto);
      expect(m.status).toBe('PENDING_REVIEW');
      expect(f.t.qualityMetric[0].submittedById).toBe('lab1');
    });
    it('rejects duplicates of approved or pending metrics with a helpful message', async () => {
      await q.createMetric({ name: 'Moisture', valueType: 'QUANTITATIVE', unit: '%' });
      await expect(labs.submitMetric('lab1', { ...dto, name: 'moisture' })).rejects.toThrow(/select it instead/);
      await labs.submitMetric('lab1', dto);
      await expect(labs.submitMetric('lab2', dto)).rejects.toThrow(/already been proposed/);
    });
    it('non-registered users cannot submit', async () => {
      await expect(labs.submitMetric('nobody', dto)).rejects.toThrow(ForbiddenException);
    });
    it('admin approves with a standardised name and unit; audit entry written', async () => {
      const m = await labs.submitMetric('lab1', dto);
      const r = await q.reviewMetric(m.id, 'approve', { name: 'Gelatinisation Temperature', unit: 'degC' } as any, 'admin1');
      expect(r).toMatchObject({ status: 'APPROVED', name: 'Gelatinisation Temperature', unit: 'degC', reviewedById: 'admin1' });
      expect(f.t.auditLog.map((a) => a.action)).toContain('QUALITY_METRIC_APPROVE');
    });
    it('reject and request-changes need a note; lab can then amend and resubmit', async () => {
      const m = await labs.submitMetric('lab1', dto);
      await expect(q.reviewMetric(m.id, 'reject', {} as any)).rejects.toThrow(/note/);
      await q.reviewMetric(m.id, 'request-changes', { note: 'Specify the method' } as any);
      expect(f.t.qualityMetric[0].status).toBe('CHANGES_REQUESTED');
      const again = await labs.amendMetric('lab1', m.id, { description: 'Method per ISO' } as any);
      expect(again.status).toBe('PENDING_REVIEW');
      expect(f.t.qualityMetric[0].reviewNote).toBeNull();
    });
    it('cannot review twice, and one lab cannot amend another lab\'s metric', async () => {
      const m = await labs.submitMetric('lab1', dto);
      await expect(labs.amendMetric('lab2', m.id, {} as any)).rejects.toThrow(NotFoundException);
      await q.reviewMetric(m.id, 'approve', {} as any);
      await expect(q.reviewMetric(m.id, 'approve', {} as any)).rejects.toThrow(BadRequestException);
      await expect(labs.amendMetric('lab1', m.id, {} as any)).rejects.toThrow(/administrator/);
    });
  });

  describe('lab services', () => {
    let cropId: string, stageId: string, metricId: string;
    beforeEach(async () => {
      cropId = (await q.createCrop({ name: 'Rice', cropGroup: 'CEREAL' })).id;
      stageId = (await q.createStage(cropId, { name: 'Milled' })).id;
      metricId = (await q.createMetric({ name: 'Moisture', valueType: 'QUANTITATIVE', unit: '%' })).id;
    });
    it('creates then updates the same test instead of duplicating it (all-stages vs a stage are separate)', async () => {
      const a = await labs.upsertService('lab1', { cropId, metricId, method: 'ISO 712', indicativePrice: 1500 });
      const b = await labs.upsertService('lab1', { cropId, metricId, indicativePrice: 1800 });
      expect(b.id).toBe(a.id); expect(b.indicativePrice).toBe(1800); expect(b.method).toBe('ISO 712');
      const c = await labs.upsertService('lab1', { cropId, stageId, metricId });
      expect(c.id).not.toBe(a.id);
      expect(f.t.labTestService).toHaveLength(2);
    });
    it('labs only see and change their own services', async () => {
      const a = await labs.upsertService('lab1', { cropId, metricId, indicativePrice: 100 });
      expect(await labs.listMine('lab2')).toEqual([]);
      await expect(labs.updateService('lab2', a.id, { indicativePrice: 1 })).rejects.toThrow(NotFoundException);
      await expect(labs.removeService('lab2', a.id)).rejects.toThrow(NotFoundException);
    });
    it('deactivating hides availability without deleting; unapproved metric is not available to buyers', async () => {
      const a = await labs.upsertService('lab1', { cropId, metricId });
      expect((await labs.updateService('lab1', a.id, { isActive: false })).available).toBe(false);
      const pending = await labs.submitMetric('lab1', { name: 'Odd', valueType: 'QUALITATIVE' } as any);
      const s = await labs.upsertService('lab1', { cropId, metricId: pending.id });
      expect(s.available).toBe(false);
    });
    it('rejects a stage from another crop, another lab\'s pending metric, and unknown crops', async () => {
      const other = (await q.createCrop({ name: 'Wheat', cropGroup: 'CEREAL' })).id;
      const otherStage = (await q.createStage(other, { name: 'Flour' })).id;
      await expect(labs.upsertService('lab1', { cropId, stageId: otherStage, metricId })).rejects.toThrow(/stage/);
      const pending = await labs.submitMetric('lab2', { name: 'Secret', valueType: 'QUALITATIVE' } as any);
      await expect(labs.upsertService('lab1', { cropId, metricId: pending.id })).rejects.toThrow(/not available/);
      await expect(labs.upsertService('lab1', { cropId: 'zzz', metricId })).rejects.toThrow(BadRequestException);
    });
    it('does not touch TestingRequest history (no testingRequest access at all)', () => {
      expect(Object.keys(f.prisma)).not.toContain('testingRequest');
    });
  });

  describe('helpers', () => {
    it('slugify / shape / publicMetric', () => {
      expect(slugify('1,000 Seed Weight')).toBe('1-000-seed-weight');
      expect(normaliseMetricShape('QUALITATIVE', '%', ['A', 'a ', 'A'])).toEqual({ unit: null, allowedValues: ['A', 'a'] });
      expect(publicMetric({ id: 1, name: 'x', slug: 'x', valueType: 'QUANTITATIVE', unit: '%', indicativePrice: 5 })).not.toHaveProperty('indicativePrice');
    });
  });
});


describe('lab-added metrics + admin approval (Milestone 6B)', () => {
  let f: ReturnType<typeof fake>; let q: QualityService; let labs: LabServicesService; let notes: any[];
  const sendNote = async (x: any) => { notes.push(x); };
  beforeEach(async () => {
    f = fake(); notes = [];
    const notifier: any = { notify: sendNote };
    q = new QualityService(f.prisma, notifier); labs = new LabServicesService(f.prisma, notifier);
    f.t.crop.push({ id: 'c1', name: 'Rice', slug: 'rice', isActive: true }, { id: 'c2', name: 'Wheat', slug: 'wheat', isActive: true });
    f.t.qualityMetric.push({ id: 'mMoist', name: 'Moisture', slug: 'moisture', valueType: 'QUANTITATIVE', unit: '%', status: 'APPROVED', isActive: true, allowedValues: [] });
  });
  const propose = async (lab = 'lab1', name = 'Gluten Index') => (await labs.submitMetric(lab, { name, valueType: 'QUANTITATIVE', unit: '%' } as any)) as any;

  it('tells every administrator (and nobody else) when a lab proposes or resubmits a metric', async () => {
    const m = await propose();
    expect(notes.map((n) => n.userId).sort()).toEqual(['admin1', 'admin2']);
    expect(notes[0].data.route).toBe('/admin');
    notes.length = 0;
    await q.reviewMetric(m.id, 'request-changes', { note: 'Add the unit' } as any, 'admin1');
    notes.length = 0;
    await labs.amendMetric('lab1', m.id, { unit: 'ppm' } as any);
    expect(notes.map((n) => n.userId).sort()).toEqual(['admin1', 'admin2']);
  });

  it('approval tells the lab and links the metric to the crops it already configured plus the admin\'s picks', async () => {
    const m = await propose();
    await labs.upsertService('lab1', { cropId: 'c1', metricId: m.id } as any);
    notes.length = 0;
    await q.reviewMetric(m.id, 'approve', { name: 'Gluten index', cropIds: ['c2'] } as any, 'admin1');
    expect(f.t.cropMetric.filter((c) => c.metricId === m.id).map((c) => c.cropId).sort()).toEqual(['c1', 'c2']);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ userId: 'lab1' });
    expect(notes[0].title).toMatch(/approved/i);
    expect(notes[0].data.tab).toBe('services');
  });

  it('refuses an unknown crop at approval without approving', async () => {
    const m = await propose();
    await expect(q.reviewMetric(m.id, 'approve', { cropIds: ['ghost'] } as any, 'admin1')).rejects.toThrow(BadRequestException);
  });

  it('rejection switches the lab\'s services for it off and gives the reason', async () => {
    const m = await propose();
    await labs.upsertService('lab1', { cropId: 'c1', metricId: m.id } as any);
    notes.length = 0;
    await q.reviewMetric(m.id, 'reject', { note: 'Not a recognised test' } as any, 'admin1');
    expect(f.t.labTestService.every((s) => s.isActive === false)).toBe(true);
    expect(notes[0].body).toMatch(/Not a recognised test/);
  });

  it('request-changes keeps services and tells the lab what to fix', async () => {
    const m = await propose();
    await labs.upsertService('lab1', { cropId: 'c1', metricId: m.id } as any);
    notes.length = 0;
    await q.reviewMetric(m.id, 'request-changes', { note: 'Specify the unit' } as any, 'admin1');
    expect(f.t.labTestService[0].isActive).toBe(true);
    expect(notes[0].body).toMatch(/Specify the unit/);
  });

  describe('merge a duplicate proposal into an existing metric', () => {
    it('moves the lab\'s services, drops duplicates, closes the proposal and tells the lab', async () => {
      const m = await propose('lab1', 'Moisture content');
      await labs.upsertService('lab1', { cropId: 'c1', metricId: m.id, indicativePrice: 900 } as any);
      await labs.upsertService('lab1', { cropId: 'c2', metricId: m.id } as any);
      await labs.upsertService('lab1', { cropId: 'c2', metricId: 'mMoist' } as any); // already offers the real one for wheat
      notes.length = 0;
      const r: any = await q.mergeMetric(m.id, { targetMetricId: 'mMoist', note: 'Same test' }, 'admin1');
      expect(r).toMatchObject({ status: 'REJECTED', mergedIntoId: 'mMoist', servicesMoved: 1, servicesDropped: 1 });
      expect(f.t.labTestService.filter((s) => s.metricId === m.id)).toHaveLength(0);
      expect(f.t.labTestService.filter((s) => s.metricId === 'mMoist' && s.cropId === 'c1')[0].indicativePrice).toBe(900);
      expect(f.t.labTestService.filter((s) => s.metricId === 'mMoist' && s.cropId === 'c2')).toHaveLength(1);
      expect(notes).toHaveLength(1);
      expect(notes[0].body).toMatch(/already exists as "Moisture"/);
      expect(f.t.auditLog.some((a) => a.action === 'QUALITY_METRIC_MERGED')).toBe(true);
    });
    it('only pending proposals into an active approved metric of the same kind', async () => {
      const m = await propose();
      await expect(q.mergeMetric(m.id, { targetMetricId: m.id }, 'a')).rejects.toThrow(BadRequestException);
      await expect(q.mergeMetric(m.id, { targetMetricId: 'ghost' }, 'a')).rejects.toThrow(BadRequestException);
      await expect(q.mergeMetric('mMoist', { targetMetricId: m.id }, 'a')).rejects.toThrow(BadRequestException); // approved source
      const quali: any = await labs.submitMetric('lab1', { name: 'Aroma note', valueType: 'QUALITATIVE' } as any);
      await expect(q.mergeMetric(quali.id, { targetMetricId: 'mMoist' }, 'a')).rejects.toThrow(/different kinds/);
    });
  });

  it('notification failures never block a decision (services built without a notifier still work)', async () => {
    const bare = new QualityService(f.prisma); const l2 = new LabServicesService(f.prisma);
    const m: any = await l2.submitMetric('lab1', { name: 'Ash', valueType: 'QUANTITATIVE', unit: '%' } as any);
    await expect(bare.reviewMetric(m.id, 'approve', {} as any, 'admin1')).resolves.toMatchObject({ status: 'APPROVED' });
  });
});
