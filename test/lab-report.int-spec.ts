/** Permanent laboratory report versions against a REAL Postgres (see test/transport.int-spec.ts for how to run). */
import { PrismaClient } from '@prisma/client';
import { TestingReportService } from '../src/testing/testing-report.service';
import { TestingService } from '../src/testing/testing.service';
import { buildServices, connect, describeDb, makeUser, uniq } from './helpers/integration';

describeDb('Laboratory report versions (real database)', () => {
  let prisma: PrismaClient; let testing: TestingService; let reports: TestingReportService;
  let buyerId: string; let labId: string;
  const metrics = [{ id: 'm1', name: 'Moisture', unit: '%', valueType: 'QUANTITATIVE' }];
  const row = (value: string) => ({ metricId: 'm1', name: 'Moisture', unit: '%', valueType: 'QUANTITATIVE', value, remark: null });

  beforeAll(async () => {
    prisma = await connect();
    const { notifications } = buildServices(prisma);
    const storage: any = { getPresignedUrl: async (k: string) => `https://signed/${k}`, deleteObject: async () => undefined };
    testing = new TestingService(prisma as any, notifications, storage);
    reports = new TestingReportService(prisma as any, notifications, storage);
    buyerId = (await makeUser(prisma, 'BUYER')).id;
    labId = (await makeUser(prisma, 'TESTING_AGENCY')).id;
    await prisma.testingAgencyProfile.create({ data: { userId: labId, name: 'IT Lab', city: 'Lahore', province: 'Punjab', services: ['Moisture'], accreditations: ['ISO 17025'], basePrice: 1000, turnaroundHours: 48 } as any });
  });
  afterAll(async () => { await prisma.$disconnect(); });

  const request = async (o: any = {}) => (await prisma.testingRequest.create({
    data: { requestNumber: `IT-${uniq()}`, requesterId: buyerId, agencyId: labId, servicesRequested: ['Moisture'], requestedMetrics: metrics, results: [row('12.5')], fee: 0, status: 'IN_PROGRESS', reportFileKey: 'lab-reports/v1.pdf', reportFileName: 'V1.pdf', ...o } as any,
  })).id;
  const correct = (id: string, base: number, value: string) => reports.amend(labId, id, { data: JSON.stringify({ baseVersion: base, reason: 'Mistyped', results: [{ metricId: 'm1', value }] }) });

  it('keeps the original after a correction, and the database refuses to change or delete any version', async () => {
    const id = await request();
    await testing.submitReport(id, labId, { reportData: { notes: 'First' } });
    await correct(id, 1, '13.1');
    const list = await reports.list(id, buyerId, 'BUYER');
    expect(list.map((v) => [v.version, v.results[0].value, v.notes, v.fileName, v.amendmentReason])).toEqual([[2, '13.1', null, null, 'Mistyped'], [1, '12.5', 'First', 'V1.pdf', null]]);
    expect(list[1].lab).toEqual({ name: 'IT Lab', city: 'Lahore', province: 'Punjab', accreditations: ['ISO 17025'] });
    const live: any = await prisma.testingRequest.findUnique({ where: { id } });
    expect([live.results[0].value, live.reportData, live.reportFileKey]).toEqual(['13.1', null, null]);

    await expect(prisma.testingReport.updateMany({ where: { requestId: id }, data: { labName: 'x' } })).rejects.toThrow(/permanent/);
    await expect(prisma.testingReport.deleteMany({ where: { requestId: id } })).rejects.toThrow(/permanent/);
    await expect(prisma.testingRequest.delete({ where: { id } })).rejects.toThrow();
    expect(await prisma.testingReport.count({ where: { requestId: id } })).toBe(2);
  });

  it('simultaneous submissions store one report; simultaneous corrections add one version', async () => {
    const id = await request();
    const ok = (rs: PromiseSettledResult<any>[]) => rs.filter((r) => r.status === 'fulfilled').length;
    expect(ok(await Promise.allSettled([1, 2, 3].map(() => testing.submitReport(id, labId, {}))))).toBe(1);
    expect(ok(await Promise.allSettled(['1', '2', '3'].map((v) => correct(id, 1, v))))).toBe(1);
    expect(await prisma.testingReport.count({ where: { requestId: id } })).toBe(2);
  });

  it('a request completed without a stored version keeps its report as version 1 when corrected', async () => {
    const id = await request({ status: 'COMPLETED', completedAt: new Date('2026-12-01') });
    await correct(id, 1, '14');
    const rows: any[] = await prisma.testingReport.findMany({ where: { requestId: id }, orderBy: { version: 'asc' } });
    expect(rows.map((r) => [r.version, r.results[0].value, r.fileKey])).toEqual([[1, '12.5', 'lab-reports/v1.pdf'], [2, '14', null]]);
  });
});
