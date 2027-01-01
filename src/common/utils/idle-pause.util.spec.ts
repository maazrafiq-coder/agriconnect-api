import { IdlePause, PAUSE_MS } from './idle-pause.util';

describe('IdlePause', () => {
  afterEach(() => jest.useRealTimers());

  it('pauses for an hour only when there is nothing to do', async () => {
    jest.useFakeTimers();
    const p = new IdlePause();
    await p.check(async () => false);
    expect(p.paused).toBe(false);
    await p.check(async () => true);
    expect(p.paused).toBe(true);
    jest.setSystemTime(Date.now() + PAUSE_MS);
    expect(p.paused).toBe(false);
  });

  it('wakes at once, also when woken while the check was still running', async () => {
    const p = new IdlePause();
    await p.check(async () => true); p.wake();
    expect(p.paused).toBe(false);
    await p.check(async () => { p.wake(); return true; });
    expect(p.paused).toBe(false);
  });

  it('stays awake when the check fails', async () => {
    const p = new IdlePause();
    await expect(p.check(async () => { throw new Error('database down'); })).rejects.toThrow();
    expect(p.paused).toBe(false);
  });
});
