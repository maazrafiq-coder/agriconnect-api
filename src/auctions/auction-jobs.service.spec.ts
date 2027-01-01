import { AuctionConfigService } from './auction-config.service';
import { AuctionJobsService } from './auction-jobs.service';

/** Nothing exists unless a test adds it; `queries` counts what the clock asks the database. */
function setup(open: Partial<Record<'auction' | 'stockHold' | 'auctionDeposit' | 'auctionAward' | 'qualityCase', boolean>> = {}, on = false) {
  const state = { on, open };
  const prisma: any = { $queryRaw: jest.fn().mockResolvedValue([]), platformSetting: { findUnique: jest.fn(async () => ({ value: String(state.on) })), upsert: jest.fn(async (a: any) => { state.on = a.create.value === 'true'; }) }, adminAuditLog: { create: jest.fn() }, auditLog: { create: jest.fn() } };
  for (const m of ['auction', 'stockHold', 'auctionDeposit', 'auctionAward', 'qualityCase'] as const) {
    prisma[m] = { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn(async () => ((state.open as any)[m] ? { id: 'x' } : null)) };
  }
  const config = new AuctionConfigService(prisma);
  const cases: any = { sweep: jest.fn().mockResolvedValue(undefined) };
  const jobs = new AuctionJobsService(prisma, {} as any, {} as any, {} as any, cases, config);
  const ticks = async () => { prisma.$queryRaw.mockClear(); await jobs.tick(); return prisma.$queryRaw.mock.calls.length; };
  return { prisma, config, jobs, state, cases, ticks };
}

describe('AuctionJobsService while auctions are off', () => {
  it('stops asking the database when nothing is open', async () => {
    const t = setup();
    expect(await t.ticks()).toBe(1); // after a start it looks first
    await t.jobs.sweep();
    expect(await t.ticks()).toBe(0);
    await t.jobs.sweep();
    expect(t.cases.sweep).toHaveBeenCalledTimes(1);
  });

  it.each(['auction', 'stockHold', 'auctionDeposit', 'auctionAward', 'qualityCase'] as const)('goes on while there is an open %s, and rests once it is finished', async (kind) => {
    const t = setup({ [kind]: true });
    await t.jobs.sweep();
    expect(await t.ticks()).toBe(1);
    t.state.open = {};
    await t.jobs.sweep();
    expect(await t.ticks()).toBe(0);
  });

  it('starts again at once when an administrator turns auctions on', async () => {
    const t = setup();
    await t.jobs.sweep();
    await t.config.setEnabled(true, 'admin');
    expect(await t.ticks()).toBe(1);
    await t.jobs.sweep();
    expect(await t.ticks()).toBe(1);
  });

  it('starts again when another server turned auctions on and this one notices', async () => {
    const t = setup();
    await t.jobs.sweep();
    t.state.on = true;
    await t.config.enabled();
    expect(await t.ticks()).toBe(1);
  });

  it('never rests when it cannot tell whether something is open', async () => {
    const t = setup();
    t.prisma.stockHold.findFirst.mockRejectedValue(new Error('database down'));
    jest.spyOn((t.jobs as any).logger, 'error').mockImplementation(() => undefined);
    await t.jobs.sweep();
    expect(await t.ticks()).toBe(1);
  });
});
