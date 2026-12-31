// The clock of the auction service. Bids check the time themselves, so a late or repeated run can never let a late bid in
// or produce a second result: these jobs only record what the clock already decided.
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression, Interval } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { AuctionsService } from './auctions.service';
import { AuctionClosingService } from './auction-closing.service';
import { AuctionDepositsService } from './auction-deposits.service';
import { QualityCasesService } from './quality-cases.service';

@Injectable()
export class AuctionJobsService {
  private readonly logger = new Logger(AuctionJobsService.name);
  private ticking = false;
  private sweeping = false;
  constructor(private prisma: PrismaService, private auctions: AuctionsService, private closing: AuctionClosingService, private deposits: AuctionDepositsService, private cases: QualityCasesService) {}

  private async each(name: string, ids: { id: string }[], job: (id: string) => Promise<unknown>) {
    for (const { id } of ids) await job(id).catch((e: any) => this.logger.error(`Auction ${name} failed for ${id}: ${e?.message}`)); // one bad auction never holds up the others
  }

  @Interval(2000)
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const rows = await this.prisma.$queryRaw<{ id: string; job: string }[]>`
        SELECT "id", CASE WHEN "status" = 'SCHEDULED' THEN 'start' WHEN "status" = 'LIVE' THEN 'close' ELSE 'lapse' END AS job FROM "auctions"
        WHERE ("status" = 'SCHEDULED' AND "startsAt" <= (clock_timestamp() AT TIME ZONE 'UTC')) OR ("status" = 'LIVE' AND "closesAt" <= (clock_timestamp() AT TIME ZONE 'UTC')) OR ("status" = 'CLOSED' AND "decideBy" <= (clock_timestamp() AT TIME ZONE 'UTC')) LIMIT 200`;
      const of = (job: string) => rows.filter((r) => r.job === job);
      await this.each('start', of('start'), (id) => this.closing.start(id));
      await this.each('close', of('close'), (id) => this.closing.close(id));
      await this.each('lapse', of('lapse'), (id) => this.closing.noAward(id, null, 'The buyer did not accept an offer in time.'));
    } catch (e: any) { this.logger.error(`Auction clock failed: ${e?.message}`); } finally { this.ticking = false; }
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async sweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      for (const [name, job] of [['certificates', () => this.withdrawnCertificates()], ['reminders', () => this.startingSoon()], ['deposits', () => this.refunds()], ['cases', () => this.cases.sweep()]] as const) {
        await job().catch((e: any) => this.logger.error(`Auction job "${name}" failed: ${e?.message}`));
      }
    } finally { this.sweeping = false; }
  }

  /** A live auction stops when its certificate is suspended or revoked. */
  async withdrawnCertificates() {
    const rows = await this.prisma.auction.findMany({ where: { type: 'SELLER', status: 'LIVE', certificate: { status: { not: 'VALID' } } }, select: { id: true } });
    await this.each('certificate check', rows, async (id) => {
      const a = await this.prisma.$transaction(async (tx) => {
        const { auction, now } = await this.auctions.lock(tx, id);
        return auction.status === 'LIVE' ? this.auctions.cancelLocked(tx, auction, now, null, 'The laboratory certificate for these goods was withdrawn.') : null;
      });
      if (a) { await this.auctions.afterCancel(a); await this.deposits.settle(id); }
    });
  }

  async startingSoon() {
    const rows = await this.prisma.auction.findMany({ where: { status: 'SCHEDULED', startsAt: { gt: new Date(), lte: new Date(Date.now() + 30 * 60_000) } }, include: { participants: { select: { userId: true } } } });
    for (const a of rows) await this.auctions.once(`auction-starting:${a.id}`, async () => [a.creatorId, ...a.participants.map((p) => p.userId)].map((u) => this.auctions.notice(u, a, 'Auction starting soon', `${a.auctionNumber}: ${a.title}`)));
  }

  /** Deposits whose auction ended or whose order was completed since the last run. */
  async refunds() {
    const rows = await this.prisma.auctionDeposit.findMany({ where: { status: 'VERIFIED', auction: { status: { in: ['AWARDED', 'PARTIALLY_AWARDED', 'UNSUCCESSFUL', 'CANCELLED'] } } }, distinct: ['auctionId'], select: { auctionId: true }, take: 500 });
    await this.each('refund check', rows.map((r) => ({ id: r.auctionId })), (id) => this.deposits.settle(id));
  }
}
