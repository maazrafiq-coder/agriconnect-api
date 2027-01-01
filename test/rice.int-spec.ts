/** e-Rice Analyzer against a real PostgreSQL. Claude and the file storage are stand-ins; everything else is real. */
import { PrismaClient } from '@prisma/client';
import { RiceConfigService } from '../src/rice/rice-config.service';
import { RiceService } from '../src/rice/rice.service';
import { AnalysisError } from '../src/rice/rice-claude.service';
import { LotCertificatesService } from '../src/auctions/lot-certificates.service';
import { buildServices, connect, describeDb, makeProduct, makeUser, uniq } from './helpers/integration';

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'), Buffer.from([0xff, 0xda, 0, 2, 1, 2, 0xff, 0xd9])]);
const good = JSON.stringify({ ok: true, pxPerMm: 12, grains: [...Array(90).fill([7.2, 1.8]), ...Array(10).fill([3, 1.8])], touching: 1, cut: 0 });
const bad = JSON.stringify({ ok: false, reason: 'Too many grains touch each other.' });
const answer = { is_rice: true, chalky_pct: 1, damaged_pct: 0.5, variety: { name: 'Super Kernel Basmati', confidence: 'Medium' }, avg_grain_length_mm: 9.9, quality_grade: 'A — Premium Export', observations: 'Clean.' };
const DAY = 86_400_000;

describeDb('e-Rice Analyzer (real database)', () => {
  let prisma: PrismaClient, rice: RiceService, config: RiceConfigService, admin: any, storage: any, claude: any;
  const files = new Map<string, Buffer>();
  let failDelete = false;
  const dto = (x: any = {}) => ({ sampleType: 'MILLED_RICE', measurement: good, consent: 'true', ...x }) as any;
  const settle = async (id: string) => { for (let i = 0; i < 100; i++) { const s = await prisma.riceScan.findUniqueOrThrow({ where: { id } }); if (s.status !== 'PROCESSING') { await new Promise((r) => setTimeout(r, 30)); return s; } await new Promise((r) => setTimeout(r, 20)); } throw new Error('scan never finished'); };
  const scan = async (uid: string, x?: any, key?: string) => { const s = await rice.create(uid, dto(x), { buffer: JPG }, key); await settle(s.id); return rice.get(uid, s.id); };

  beforeAll(async () => {
    prisma = await connect(); admin = await makeUser(prisma, 'ADMIN');
    storage = { putObject: async (k: string, b: Buffer) => void files.set(k, b), deleteObject: async (k: string) => void files.delete(k), removeObject: async (k: string) => { if (failDelete) throw new Error('storage down'); files.delete(k); }, getPresignedUrl: async (k: string) => `https://example.test/${k}` };
    claude = { configured: () => true, model: () => 'test', analyse: jest.fn(async () => ({ answer, model: 'test', inputTokens: 10, outputTokens: 5 })) };
    config = new RiceConfigService(prisma as any, claude); rice = new RiceService(prisma as any, storage, buildServices(prisma).notifications, config, claude);
    await config.save({ enabled: true, dailyLimit: 10, imageRetentionDays: 90 }, admin.id);
  });
  afterEach(() => { claude.analyse.mockImplementation(async () => ({ answer, model: 'test', inputTokens: 10, outputTokens: 5 })); claude.configured = () => true; failDelete = false; });
  afterAll(async () => { await prisma.platformSetting.deleteMany({ where: { key: 'rice_analyzer_config' } }); await prisma.$disconnect(); });

  it('completes a scan with figures from the grains, not from Claude, and tells the owner', async () => {
    const u = await makeUser(prisma, 'FARMER'), s = await scan(u.id, { sampleReference: 'Bag 4', variety: 'Super', moisturePct: 12.5 });
    expect(s).toMatchObject({ status: 'COMPLETED', sampleReference: 'Bag 4', moisturePct: 12.5, hasImage: true, disclaimer: expect.stringMatching(/Not a laboratory certificate/), results: { avgLengthMm: 7.2, brokenPct: 10, b2Pct: 10, b3Pct: 0 }, assessment: { variety: { name: 'Super Kernel Basmati' } } });
    expect(s.scanNumber).toMatch(/^RSC-\d{4}-\d{6}$/);
    expect(s.grade).toBeTruthy();
    expect(+s.imageExpiresAt - +s.createdAt).toBeGreaterThan(89 * DAY);
    const n = await prisma.notification.findMany({ where: { userId: u.id } });
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ type: 'ANALYSIS_UPDATE', data: { route: '/rice-analyzer', tab: 'history', entityId: s.id } });
  });

  it('reports as PDF and Excel, and compares only the person’s own completed scans', async () => {
    const u = await makeUser(prisma, 'FARMER'), other = await makeUser(prisma, 'FARMER');
    await prisma.userProfile.create({ data: { userId: u.id, fullName: 'Test Owner' } });
    const a = await scan(u.id, { sampleReference: 'Bag A' }), b = await scan(u.id, { measurement: bad }), theirs = await scan(other.id);
    expect(a).toMatchObject({ checks: { overall: 'PASS' }, contact: { name: 'Test Owner' }, assessment: { opinion: { priceTier: null } } });
    expect(a.grains[0]).toEqual([7.2, 1.8, 'Whole']); expect(a.grains[99][2]).toBe('B2');
    const pdf = await rice.report(u.id, a.id), xlsx = await rice.report(u.id, a.id, 'xlsx');
    expect([pdf.fileName, xlsx.fileName]).toEqual([`${a.scanNumber}.pdf`, `${a.scanNumber}.xlsx`]);
    expect(files.get(`rice-reports/${a.id}/${a.scanNumber}.pdf`)!.subarray(0, 4).toString()).toBe('%PDF'); expect(files.get(`rice-reports/${a.id}/${a.scanNumber}.xlsx`)!.subarray(0, 2).toString()).toBe('PK');
    const c: any = await rice.compare(u.id, [b.id, a.id]);
    expect(c.scans.map((x: any) => x.id)).toEqual([b.id, a.id]); expect(c.rows.find((x: any) => x.label === 'Total broken, %')).toMatchObject({ values: [null, 10], best: [] });
    expect((await rice.compare(u.id, [a.id, b.id], 'xlsx') as any).url).toMatch(/\.xlsx$/);
    await expect(rice.compare(u.id, [a.id, theirs.id])).rejects.toThrow(/not found/i); await expect(rice.compare(u.id, [a.id, a.id])).rejects.toThrow(/Choose 2/); await expect(rice.report(other.id, a.id, 'xlsx')).rejects.toThrow(/not found/i);
  });

  it('gives no size, breakage, score or grade when measuring failed', async () => {
    const s = await scan((await makeUser(prisma, 'BUYER')).id, { measurement: bad });
    expect(s).toMatchObject({ status: 'COMPLETED', results: null, score: null, grade: null, grains: [], measuring: { ok: false, reason: 'Too many grains touch each other.' } });
    await expect(prisma.riceScan.create({ data: { scanNumber: uniq(), userId: admin.id, sampleType: 'PADDY', analyzerVersion: 'x', consentAt: new Date(), measurement: {}, imageExpiresAt: new Date(), score: 100, grade: 'A' } })).rejects.toThrow(/rice_scans_score_needs_results/);
  });

  it('refuses other files, a missing photo and scans while the service is off', async () => {
    const u = await makeUser(prisma, 'FARMER');
    await expect(rice.create(u.id, dto(), { buffer: Buffer.from('%PDF-1.4 not a photo at all') })).rejects.toThrow(/JPG/);
    await expect(rice.create(u.id, dto(), undefined)).rejects.toThrow(/Attach/);
    await expect(rice.create(u.id, dto(), { buffer: Buffer.concat([JPG, Buffer.alloc(4 * 1024 * 1024)]) })).rejects.toThrow(/too large/);
    claude.configured = () => false;
    await expect(rice.create(u.id, dto(), { buffer: JPG })).rejects.toThrow(/not open/);
    await config.save({ enabled: false }, admin.id);
    await expect(config.save({ enabled: true }, admin.id)).rejects.toThrow(/API key/);
    claude.configured = () => true;
    await expect(rice.create(u.id, dto(), { buffer: JPG })).rejects.toThrow(/not open/);
    await config.save({ enabled: true }, admin.id);
    expect(await prisma.riceScan.count({ where: { userId: u.id } })).toBe(0);
  });

  it('keeps to the daily limit, also for scans sent together, and repeats are not new scans', async () => {
    const u = await makeUser(prisma, 'FARMER'); await config.save({ dailyLimit: 2 }, admin.id);
    try {
      let release: any; const held = new Promise((r) => { release = r; }); // the first scan is still running when the others arrive
      claude.analyse.mockImplementationOnce(async () => { await held; return { answer, model: 'test', inputTokens: 1, outputTokens: 1 }; });
      const both = await Promise.allSettled([1, 2, 3].map(() => rice.create(u.id, dto(), { buffer: JPG })));
      expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      release(); await settle((await prisma.riceScan.findFirstOrThrow({ where: { userId: u.id } })).id);
      const key = uniq().padEnd(12, 'x'), a = await scan(u.id, {}, key), b = await rice.create(u.id, dto(), { buffer: JPG }, key);
      expect(b.id).toBe(a.id);
      await expect(rice.create(u.id, dto(), { buffer: JPG })).rejects.toMatchObject({ status: 429 });
      expect(await rice.list(u.id)).toMatchObject({ usedToday: 2, dailyLimit: 2, meta: { total: 2 } });
    } finally { await config.save({ dailyLimit: 10 }, admin.id); }
  });

  it("does not count our own failures, and deletes the failed scan's photo", async () => {
    const u = await makeUser(prisma, 'FARMER');
    claude.analyse.mockRejectedValueOnce(new AnalysisError('Not available right now.', true));
    const s = await scan(u.id);
    expect(s).toMatchObject({ status: 'FAILED', failureReason: 'Not available right now.', hasImage: false });
    expect((await rice.list(u.id)).usedToday).toBe(0);
    expect(files.has(`rice-scans/${s.id}.jpg`)).toBe(false);
    claude.analyse.mockResolvedValueOnce({ answer: { is_rice: false }, model: 'test', inputTokens: 1, outputTokens: 1 });
    expect(await scan(u.id)).toMatchObject({ status: 'FAILED', failureReason: expect.stringMatching(/No rice/) });
    expect((await rice.list(u.id)).usedToday).toBe(1);
  });

  it('keeps scans private until the owner shows them on a public listing', async () => {
    const [seller, buyer] = [await makeUser(prisma, 'MILLER'), await makeUser(prisma, 'BUYER')], s = await scan(seller.id, { sampleReference: 'private ref' });
    const listing = await makeProduct(prisma, seller.id), other = await makeProduct(prisma, buyer.id), draft = await makeProduct(prisma, seller.id, { status: 'DRAFT' }), wheat = await makeProduct(prisma, seller.id, { category: 'wheat' });
    for (const f of [() => rice.get(buyer.id, s.id), () => rice.imageUrl(buyer.id, s.id), () => rice.report(buyer.id, s.id), () => rice.deleteImage(buyer.id, s.id), () => rice.link(buyer.id, s.id, { productId: other.id }), () => rice.link(seller.id, s.id, { productId: other.id }), () => rice.link(seller.id, s.id, { productId: wheat.id })]) await expect(f()).rejects.toThrow(/not found/i);
    await expect(rice.link(seller.id, s.id, {})).rejects.toThrow(/Choose one/);
    await rice.link(seller.id, s.id, { productId: draft.id });
    expect(await rice.shownOn(buyer.id, { productId: draft.id })).toEqual([]);
    await expect(rice.report(buyer.id, s.id)).rejects.toThrow(/not found/i);
    await rice.link(seller.id, s.id, { productId: listing.id });
    const linked = await rice.link(seller.id, s.id, { productId: listing.id });
    expect(linked.links).toHaveLength(2);
    const shown = await rice.shownOn(buyer.id, { productId: listing.id });
    expect(shown).toHaveLength(1);
    expect(JSON.stringify(shown)).not.toMatch(/"contact"|"grains"|private ref|sampleReference|hasImage|imageKey|imageExpires|userId|"links"/);
    expect((await rice.report(buyer.id, s.id)).url).toContain('-shared.pdf');
    await expect(rice.imageUrl(buyer.id, s.id)).rejects.toThrow(/not found/i);
    await expect(rice.unlink(buyer.id, linked.links.find((l: any) => l.targetId === listing.id)!.id)).rejects.toThrow(/not found/i);
    await rice.unlink(seller.id, linked.links.find((l: any) => l.targetId === listing.id)!.id);
    expect(await rice.shownOn(buyer.id, { productId: listing.id })).toEqual([]);
    await expect(rice.report(buyer.id, s.id)).rejects.toThrow(/not found/i);
  });

  it('can be shown on the seller’s own rice auction, to others only once it is published', async () => {
    const [seller, buyer] = [await makeUser(prisma, 'FARMER'), await makeUser(prisma, 'BUYER')], s = await scan(seller.id), n = uniq();
    const crop = await prisma.crop.create({ data: { name: `Rice ${n}`, slug: `rice-${n}`, cropGroup: 'CEREAL' } });
    const make = (creatorId: string, o: any = {}) => prisma.auction.create({ data: { type: 'SELLER', creatorId, title: 'Rice lot', cropId: crop.id, category: 'rice', unit: 'Tons', quantity: 5, quantityTons: 5, locationCity: 'Multan', locationProvince: 'Punjab', deliveryBy: new Date(Date.now() + 9 * DAY), transportBy: 'BUYER', paymentTerms: {}, openingPrice: 1, increment: 1, startsAt: new Date(Date.now() + DAY), closesAt: new Date(Date.now() + 2 * DAY), scheduledCloseAt: new Date(Date.now() + 2 * DAY), tolerances: [], inspectionDays: 3, ...o } });
    const mine = await make(seller.id, { status: 'SUBMITTED' });
    for (const other of [await make(buyer.id), await make(seller.id, { category: 'wheat' }), await make(seller.id, { type: 'PROCUREMENT' })]) await expect(rice.link(seller.id, s.id, { auctionId: other.id })).rejects.toThrow(/not found/i);
    await rice.link(seller.id, s.id, { auctionId: mine.id });
    expect(await rice.shownOn(buyer.id, { auctionId: mine.id })).toEqual([]);
    await prisma.auction.update({ where: { id: mine.id }, data: { status: 'SCHEDULED' } });
    expect(await rice.shownOn(buyer.id, { auctionId: mine.id })).toHaveLength(1);
    expect((await prisma.auction.findUniqueOrThrow({ where: { id: mine.id } })).certificateId).toBeNull();
    await prisma.auction.deleteMany({ where: { cropId: crop.id } }).catch(() => undefined);
  });

  it('is never usable as a laboratory certificate', async () => {
    const u = await makeUser(prisma, 'FARMER'), s = await scan(u.id); // this user's records only: other test files issue certificates at the same time
    expect(await Promise.all([prisma.lotCertificate.count({ where: { receipt: { ownerId: u.id } } }), prisma.testingReport.count({ where: { request: { requesterId: u.id } } }), prisma.testingRequest.count({ where: { requesterId: u.id } })])).toEqual([0, 0, 0]);
    const certs = new LotCertificatesService(prisma as any, buildServices(prisma).notifications, storage, buildServices(prisma).stock, {} as any);
    await expect(certs.document({ id: u.id, role: 'FARMER' } as any, s.id)).rejects.toThrow(/not found/i);
  });

  it('deletes photos on time, only records a confirmed deletion, and keeps the results', async () => {
    const u = await makeUser(prisma, 'FARMER'), s = await scan(u.id), key = `rice-scans/${s.id}.jpg`;
    await expect(prisma.riceScan.update({ where: { id: s.id }, data: { score: 100 } })).rejects.toThrow(/cannot be changed/);
    await prisma.$executeRawUnsafe('ALTER TABLE rice_scans DISABLE TRIGGER rice_scans_finished_frozen');
    await prisma.riceScan.update({ where: { id: s.id }, data: { imageExpiresAt: new Date(Date.now() - 1000) } });
    await prisma.$executeRawUnsafe('ALTER TABLE rice_scans ENABLE TRIGGER rice_scans_finished_frozen');
    await expect(rice.imageUrl(u.id, s.id)).rejects.toThrow(/deleted/);
    failDelete = true; await rice.tidy();
    expect((await prisma.riceScan.findUniqueOrThrow({ where: { id: s.id } })).imageKey).toBe(key);
    failDelete = false; await rice.tidy();
    expect(files.has(key)).toBe(false);
    expect(await rice.get(u.id, s.id)).toMatchObject({ hasImage: false, results: { grainCount: 100 }, grade: s.grade });
    const t = await scan(u.id);
    expect(await rice.deleteImage(u.id, t.id)).toMatchObject({ hasImage: false, imageDeletedAt: expect.any(Date), results: { grainCount: 100 } });
  });

  it('closes scans interrupted by a restart, and a late answer changes nothing', async () => {
    const u = await makeUser(prisma, 'FARMER'); let release: any;
    claude.analyse.mockImplementationOnce(() => new Promise((r) => { release = () => r({ answer, model: 'test', inputTokens: 1, outputTokens: 1 }); }));
    const s = await rice.create(u.id, dto(), { buffer: JPG });
    await prisma.riceScan.update({ where: { id: s.id }, data: { createdAt: new Date(Date.now() - 20 * 60_000) } });
    await rice.tidy();
    release(); await new Promise((r) => setTimeout(r, 80));
    expect(await rice.get(u.id, s.id)).toMatchObject({ status: 'FAILED', failureReason: expect.stringMatching(/interrupted/), score: null });
  });

  it('rests while the analyzer is off, but not before every due photo is deleted, and wakes for a new scan', async () => {
    const u = await makeUser(prisma, 'FARMER'), s = await scan(u.id);
    const due = async (id: string) => {
      await prisma.$executeRawUnsafe('ALTER TABLE rice_scans DISABLE TRIGGER rice_scans_finished_frozen');
      await prisma.riceScan.update({ where: { id }, data: { imageExpiresAt: new Date(Date.now() - 1000) } });
      await prisma.$executeRawUnsafe('ALTER TABLE rice_scans ENABLE TRIGGER rice_scans_finished_frozen');
    };
    const look = jest.spyOn(rice, 'removeImages');
    await config.save({ enabled: false }, admin.id);
    await due(s.id);
    failDelete = true; await rice.tidy();
    failDelete = false; await rice.tidy(); // still awake, because the photo was not deleted yet
    expect(files.has(`rice-scans/${s.id}.jpg`)).toBe(false);
    await rice.tidy(); await rice.tidy();
    expect(look).toHaveBeenCalledTimes(2);
    await config.save({ enabled: true }, admin.id);
    await scan(u.id); await rice.tidy();
    expect(look).toHaveBeenCalledTimes(3);
    look.mockRestore();
  });
});
