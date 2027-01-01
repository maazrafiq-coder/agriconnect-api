// Pushes auction changes to everyone watching, using Server-Sent Events (one plain HTTPS response that stays open).
//
// It only broadcasts: bids are ordinary authenticated requests, so a lost connection can never lose or duplicate one.
// Every server asks the database once a second which watched auctions changed (one small query for all of them), so a bid
// accepted by one server reaches people connected to another. The server that accepted it pushes immediately.
import { Injectable, Logger, MessageEvent, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { Observable, Subscriber } from 'rxjs';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const MAX_WATCHERS = 2000; // per server; beyond this the page falls back to asking every few seconds
const HEARTBEAT_MS = 20_000; // keeps proxies from closing a quiet connection

@Injectable()
export class AuctionLiveService implements OnModuleDestroy {
  private readonly logger = new Logger(AuctionLiveService.name);
  private readonly rooms = new Map<string, { version: number; watchers: Set<Subscriber<MessageEvent>> }>();
  private timer?: NodeJS.Timeout;
  private beat = 0;
  private busy = false;
  private again = false;
  /** Set by AuctionsModule, which avoids a circular dependency between the two services. */
  load?: (id: string) => Promise<any>;

  constructor(private prisma: PrismaService) {}

  get watching() { return [...this.rooms.values()].reduce((n, r) => n + r.watchers.size, 0); }

  watch(id: string): Observable<MessageEvent> {
    if (this.watching >= MAX_WATCHERS) throw new ServiceUnavailableException('Live updates are busy. The page will keep refreshing by itself.');
    return new Observable<MessageEvent>((sub) => {
      const room = this.rooms.get(id) ?? { version: -1, watchers: new Set<Subscriber<MessageEvent>>() };
      this.rooms.set(id, room);
      room.watchers.add(sub);
      this.timer ??= setInterval(() => void this.poll(), 1000);
      void this.load?.(id).then((data) => { if (!sub.closed) sub.next({ type: 'state', data }); }).catch(() => sub.complete());
      return () => {
        room.watchers.delete(sub);
        if (!room.watchers.size) this.rooms.delete(id);
        if (!this.rooms.size && this.timer) { clearInterval(this.timer); this.timer = undefined; }
      };
    });
  }

  /** Called right after a change was saved. */
  changed(id: string) { if (this.rooms.has(id)) void this.poll(); }

  async poll() {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    try {
      do {
        this.again = false;
        const ids = [...this.rooms.keys()];
        if (!ids.length) return;
        const rows = await this.prisma.$queryRaw<{ id: string; version: number }[]>`SELECT "id", "version" FROM "auctions" WHERE "id" IN (${Prisma.join(ids)})`;
        await Promise.all(rows.map(async ({ id, version }) => {
          const room = this.rooms.get(id);
          if (!room || room.version === version) return;
          const data = await this.load?.(id);
          room.version = data?.version ?? version;
          for (const w of room.watchers) w.next({ type: 'state', data });
        }));
      } while (this.again);
      if (Date.now() - this.beat > HEARTBEAT_MS) {
        this.beat = Date.now();
        for (const r of this.rooms.values()) for (const w of r.watchers) w.next({ type: 'ping', data: { serverTime: new Date() } });
      }
    } catch (e: any) { this.logger.warn(`Live update failed: ${e?.message}`); } finally { this.busy = false; }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    for (const r of this.rooms.values()) for (const w of [...r.watchers]) w.complete();
  }
}
