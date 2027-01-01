// Lets a frequent background check rest while its service is off and nothing is open, so an idle server and database can sleep.
// It looks again after an hour at the latest, in case another server turned the service on.
export const PAUSE_MS = 3_600_000;

export class IdlePause {
  private until = 0;
  private wakes = 0;

  get paused() { return Date.now() < this.until; }
  wake() { this.until = 0; this.wakes++; }

  /** Pauses when `idle` says so, unless the service was woken while it was being asked. */
  async check(idle: () => Promise<boolean>) {
    const before = this.wakes;
    if ((await idle()) && before === this.wakes) this.until = Date.now() + PAUSE_MS;
  }
}
