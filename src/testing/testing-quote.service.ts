import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { IsString, IsOptional, IsArray, IsDateString, IsNumber, IsInt, Min, Max, MaxLength, ArrayMinSize, ArrayMaxSize, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { randomUUID } from 'crypto';
import { NotificationType, TestingStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { recordAudit } from '../common/utils/audit.util';
import { destination } from '../notifications/destinations';

// Milestone 4A — laboratory confirmation + quotation, buyer approval.
//
//   REQUESTED ──(lab quotes)──────▶ QUOTED ──(buyer approves)──▶ ASSIGNED  (sample collection follows)
//       │                              │ \──(buyer rejects)────▶ QUOTE_REJECTED ─┐
//       │                              │ \──(validity passes)──▶ QUOTE_EXPIRED ──┤ lab may quote again (new version)
//       │                              │ \──(lab revises)──────▶ QUOTED (v+1)    │
//       └──(lab declines)─────▶ LAB_REJECTED ◀──(lab declines, from any open quote state)
//
// Prices live ONLY in `testing_quotes`. They are returned to the buyer and the quoting
// laboratory (and admin) - never to the seller. `fee` on the request is set to the quoted
// total when the buyer approves, replacing the old formula.

const QUOTABLE: TestingStatus[] = [TestingStatus.REQUESTED, TestingStatus.QUOTED, TestingStatus.QUOTE_REJECTED, TestingStatus.QUOTE_EXPIRED];
const BUYER_CANCELLABLE: TestingStatus[] = [TestingStatus.AWAITING_SELLER, TestingStatus.REQUESTED, TestingStatus.QUOTED, TestingStatus.QUOTE_REJECTED, TestingStatus.QUOTE_EXPIRED];
export const MAX_QUOTE_VALIDITY_DAYS = 90;
const DAY = 86_400_000;

export class QuoteLineDto {
  @IsString() @MaxLength(100) metricId: string; // catalogue metric id, or the service name for direct requests
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(10_000_000) price: number;
}
export class SendQuoteDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => QuoteLineDto) lines: QuoteLineDto[];
  @IsOptional() @IsString() @MaxLength(80) otherChargesLabel?: string;   // e.g. "Sample collection / travel"
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(10_000_000) otherCharges?: number;
  @IsOptional() @IsInt() @Min(1) @Max(MAX_QUOTE_VALIDITY_DAYS) validDays?: number;   // default 7
  @IsOptional() @IsDateString() validUntil?: string;                    // alternative to validDays
  @IsOptional() @IsInt() @Min(0) @Max(120) turnaroundDays?: number;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @IsOptional() @IsString() @MaxLength(500) revisionReason?: string;    // why this version replaces the previous one (ignored on v1)
}
export class LabDeclineDto { @IsString() @MaxLength(500) reason: string; }
// quoteId = the version the buyer was looking at. Optional only so clients that pre-date it keep working.
export class QuoteResponseDto {
  @IsOptional() @IsString() @MaxLength(100) quoteId?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
export class QuoteRejectDto {
  @IsOptional() @IsString() @MaxLength(100) quoteId?: string;
  @IsString() @MaxLength(500) reason: string;
}

const money = (n: number) => Math.round(n * 100) / 100;
const nameOf = (u: any) => u?.profile?.fullName || u?.name || 'User';

@Injectable()
export class TestingQuoteService {
  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService) {}

  private async event(requestId: string, from: string | null, to: string, actorId: string | null, actorRole: string, actorName: string | null, comment: string | null, attachments?: any) {
    try {
      await this.prisma.testingStatusEvent.create({ data: { requestId, fromStatus: from, toStatus: to, actorId, actorRole, actorName, comment, attachments: attachments ?? undefined } });
    } catch { /* the trail is best effort: it must never undo the transition */ }
  }
  private async actorName(id: string) {
    const u: any = await this.prisma.user.findUnique({ where: { id }, select: { profile: { select: { fullName: true } } } });
    return nameOf(u);
  }
  private async labName(id: string) {
    const a: any = await this.prisma.testingAgencyProfile.findUnique({ where: { userId: id } });
    return a?.name ?? 'Laboratory';
  }
  private view(q: any) {
    return {
      id: q.id, requestId: q.requestId, version: q.version, status: q.status, lines: q.lines ?? [],
      otherChargesLabel: q.otherChargesLabel ?? null, otherCharges: Number(q.otherCharges ?? 0),
      subtotal: Number(q.subtotal), total: Number(q.total), currency: q.currency,
      validUntil: q.validUntil, turnaroundDays: q.turnaroundDays ?? null, note: q.note ?? null, revisionReason: q.revisionReason ?? null,
      createdAt: q.createdAt, respondedAt: q.respondedAt ?? null, responseNote: q.responseNote ?? null,
    };
  }

  // ── expiry ────────────────────────────────────────────────────────────────
  // Quotes whose validity passed become EXPIRED; their request moves to QUOTE_EXPIRED.
  // Evaluated lazily (on lists and actions) so no scheduler is needed.
  async expireStale(scope: { requesterId?: string; agencyId?: string; requestId?: string } = {}) {
    const stale: any[] = await this.prisma.testingQuote.findMany({
      where: { status: 'SENT', validUntil: { lt: new Date() }, request: { ...(scope.requesterId ? { requesterId: scope.requesterId } : {}), ...(scope.agencyId ? { agencyId: scope.agencyId } : {}), ...(scope.requestId ? { id: scope.requestId } : {}) } },
      include: { request: { select: { id: true, requesterId: true, agencyId: true, requestNumber: true } } },
      take: 50,
    });
    for (const q of stale) {
      const closed = await this.prisma.testingQuote.updateMany({ where: { id: q.id, status: 'SENT' }, data: { status: 'EXPIRED', respondedAt: new Date() } });
      if (!closed.count) continue;
      const moved = await this.prisma.testingRequest.updateMany({ where: { id: q.requestId, status: 'QUOTED', currentQuoteId: q.id }, data: { status: 'QUOTE_EXPIRED' } });
      if (!moved.count) continue;
      await this.event(q.requestId, 'QUOTED', 'QUOTE_EXPIRED', null, 'SYSTEM', null, `Quotation v${q.version} expired`);
      for (const [uid, dest] of [[q.request.requesterId, destination('/buyer', { tab: 'testing', entityType: 'testing', entityId: q.requestId })], [q.request.agencyId, destination('/testing-portal', { entityType: 'testing', entityId: q.requestId })]] as any) {
        await this.notifications.notify({ userId: uid, type: NotificationType.TESTING_UPDATE, title: `Quotation expired - ${q.request.requestNumber}`, body: 'The quotation validity has passed. The laboratory can send a new one.', data: dest });
      }
    }
  }

  // ── laboratory ────────────────────────────────────────────────────────────
  private async loadForLab(labId: string, id: string) {
    const r: any = await this.prisma.testingRequest.findUnique({ where: { id } });
    if (!r || r.agencyId !== labId || ['AWAITING_SELLER', 'SELLER_REJECTED'].includes(r.status)) throw new NotFoundException('Request not found');
    if (!Array.isArray(r.requestedMetrics)) throw new BadRequestException('This request pre-dates quotations. Use the existing status actions for it.');
    return r;
  }

  // Pre-fills the quote form from the laboratory's own indicative prices (never sent to buyer/seller).
  async draft(labId: string, id: string) {
    await this.expireStale({ agencyId: labId, requestId: id });
    const r = await this.loadForLab(labId, id);
    const services: any[] = r.cropId ? await this.prisma.labTestService.findMany({ where: { agencyId: labId, cropId: r.cropId, isActive: true } }) : [];
    const lines = (r.requestedMetrics as any[]).map((m) => {
      const hit = services.find((s) => s.metricId === m.id && s.indicativePrice != null);
      return { metricId: m.id, name: m.name, unit: m.unit ?? null, price: hit ? Number(hit.indicativePrice) : null };
    });
    return { requestId: id, status: r.status, lines, defaultValidDays: 7, maxValidDays: MAX_QUOTE_VALIDITY_DAYS };
  }

  async send(labId: string, id: string, dto: SendQuoteDto) {
    await this.expireStale({ agencyId: labId, requestId: id });
    const r = await this.loadForLab(labId, id);
    if (!QUOTABLE.includes(r.status)) throw new BadRequestException(`A quotation cannot be sent while the request is ${String(r.status).toLowerCase().replace(/_/g, ' ')}`);

    const wanted: any[] = r.requestedMetrics;
    const byId = new Map<string, number>();
    for (const l of dto.lines ?? []) {
      if (byId.has(l.metricId)) throw new BadRequestException('A test appears twice in the quotation');
      byId.set(l.metricId, l.price);
    }
    const missing = wanted.filter((m) => !byId.has(m.id));
    const extra = [...byId.keys()].filter((k) => !wanted.some((m) => m.id === k));
    if (missing.length) throw new BadRequestException(`Add a price for: ${missing.map((m) => m.name).join(', ')}`);
    if (extra.length) throw new BadRequestException('The quotation contains tests that were not requested');
    const lines = wanted.map((m) => ({ metricId: m.id, name: m.name, unit: m.unit ?? null, price: money(byId.get(m.id)!) }));
    if (lines.some((l) => !(l.price >= 0))) throw new BadRequestException('Prices cannot be negative');
    const other = money(dto.otherCharges ?? 0);
    const subtotal = money(lines.reduce((a, l) => a + l.price, 0));
    const total = money(subtotal + other);
    if (!(total > 0)) throw new BadRequestException('The quotation total must be greater than zero');

    let validUntil: Date;
    if (dto.validUntil) validUntil = new Date(dto.validUntil);
    else validUntil = new Date(Date.now() + (dto.validDays ?? 7) * DAY);
    if (Number.isNaN(validUntil.getTime()) || validUntil.getTime() <= Date.now()) throw new BadRequestException('The quotation must be valid until a future date');
    if (validUntil.getTime() > Date.now() + MAX_QUOTE_VALIDITY_DAYS * DAY) throw new BadRequestException(`Validity cannot exceed ${MAX_QUOTE_VALIDITY_DAYS} days`);

    const lab = await this.labName(labId);
    const quoteId = randomUUID();
    const prevStatus = r.status;
    const version = await this.prisma.$transaction(async (tx: any) => {
      // The guard makes concurrent sends safe: only one can move the request while it is still quotable.
      const moved = await tx.testingRequest.updateMany({ where: { id, agencyId: labId, status: { in: QUOTABLE } }, data: { status: 'QUOTED', currentQuoteId: quoteId, quotedAt: new Date(), labRejectReason: null } });
      if (!moved.count) throw new BadRequestException('This request changed while you were preparing the quotation. Refresh and try again.');
      await tx.testingQuote.updateMany({ where: { requestId: id, status: 'SENT' }, data: { status: 'SUPERSEDED', respondedAt: new Date() } });
      const last = await tx.testingQuote.findFirst({ where: { requestId: id }, orderBy: { version: 'desc' } });
      const v = (last?.version ?? 0) + 1;
      await tx.testingQuote.create({
        data: { id: quoteId, requestId: id, version: v, status: 'SENT', lines, otherChargesLabel: dto.otherChargesLabel?.trim() || null, otherCharges: other, subtotal, total, currency: 'PKR', validUntil, turnaroundDays: dto.turnaroundDays ?? null, note: dto.note?.trim() || null, revisionReason: v > 1 ? dto.revisionReason?.trim() || null : null, createdById: labId },
      });
      return v;
    });
    await this.event(id, prevStatus, 'QUOTED', labId, 'LAB', lab, version > 1 ? `Revised quotation v${version} sent` : 'Quotation sent', { version, validUntil });
    await recordAudit(this.prisma, labId, 'TESTING_QUOTE_SENT', 'TestingRequest', id, { version });
    await this.notifications.notify({
      userId: r.requesterId, type: NotificationType.TESTING_UPDATE, title: `${version > 1 ? 'Revised quotation' : 'Quotation'} received - ${r.requestNumber}`,
      body: `${lab} sent a ${version > 1 ? 'revised ' : ''}quotation for your test request. Review and approve it before ${validUntil.toLocaleDateString('en-GB')}.`,
      data: destination('/buyer', { tab: 'testing', entityType: 'testing', entityId: id }),
    });
    return this.labView(id, labId);
  }

  async decline(labId: string, id: string, dto: LabDeclineDto) {
    await this.expireStale({ agencyId: labId, requestId: id });
    const r = await this.loadForLab(labId, id);
    const reason = (dto.reason ?? '').trim();
    if (reason.length < 3) throw new BadRequestException('Please give a reason for declining');
    if (!QUOTABLE.includes(r.status)) throw new BadRequestException(`This request cannot be declined while it is ${String(r.status).toLowerCase().replace(/_/g, ' ')}`);
    const done = await this.prisma.testingRequest.updateMany({ where: { id, agencyId: labId, status: { in: QUOTABLE } }, data: { status: 'LAB_REJECTED', labRejectReason: reason } });
    if (!done.count) throw new BadRequestException('This request changed. Refresh and try again.');
    await this.prisma.testingQuote.updateMany({ where: { requestId: id, status: 'SENT' }, data: { status: 'WITHDRAWN', respondedAt: new Date() } });
    const lab = await this.labName(labId);
    await this.event(id, r.status, 'LAB_REJECTED', labId, 'LAB', lab, reason);
    await recordAudit(this.prisma, labId, 'TESTING_REQUEST_LAB_REJECTED', 'TestingRequest', id, {});
    await this.notifications.notify({ userId: r.requesterId, type: NotificationType.TESTING_UPDATE, title: `Laboratory declined - ${r.requestNumber}`, body: `${lab} cannot take this request. Reason: ${reason}`, data: destination('/buyer', { tab: 'testing', entityType: 'testing', entityId: id }) });
    if (r.sellerId) await this.notifications.notify({ userId: r.sellerId, type: NotificationType.TESTING_UPDATE, title: 'Test request closed', body: 'The laboratory is unable to take this test request.', data: destination('/seller', { tab: 'testing', entityType: 'testing', entityId: id }) });
    return this.labView(id, labId);
  }

  private async labView(id: string, labId: string) {
    const r: any = await this.prisma.testingRequest.findFirst({ where: { id, agencyId: labId } });
    const quotes: any[] = await this.prisma.testingQuote.findMany({ where: { requestId: id }, orderBy: { version: 'desc' } });
    return { id, status: r?.status, labRejectReason: r?.labRejectReason ?? null, quotes: quotes.map((q) => this.view(q)) };
  }

  // ── buyer ────────────────────────────────────────────────────────────────
  private async loadForBuyer(buyerId: string, id: string) {
    const r: any = await this.prisma.testingRequest.findFirst({ where: { id, requesterId: buyerId } });
    if (!r) throw new NotFoundException('Request not found');
    return r;
  }
  private async currentQuote(r: any) {
    if (!r.currentQuoteId) throw new BadRequestException('There is no quotation to answer');
    const q: any = await this.prisma.testingQuote.findFirst({ where: { id: r.currentQuoteId, requestId: r.id } });
    if (!q) throw new BadRequestException('There is no quotation to answer');
    return q;
  }
  // The laboratory may revise while the buyer is reading: an answer only counts for the version on their screen.
  private assertSeen(q: any, quoteId?: string) {
    if (quoteId && quoteId !== q.id) throw new ConflictException(`The laboratory sent a newer quotation (v${q.version}). Review it before you answer.`);
  }

  async approve(buyerId: string, id: string, dto: QuoteResponseDto = {}) {
    await this.expireStale({ requesterId: buyerId, requestId: id });
    const r = await this.loadForBuyer(buyerId, id);
    if (r.status === 'QUOTE_EXPIRED') throw new BadRequestException('This quotation has expired. Ask the laboratory for a new one.');
    if (r.status !== 'QUOTED') throw new BadRequestException('There is no open quotation to approve');
    const q = await this.currentQuote(r);
    this.assertSeen(q, dto.quoteId);
    if (q.status !== 'SENT') throw new BadRequestException('This quotation is no longer open');
    if (new Date(q.validUntil).getTime() <= Date.now()) throw new BadRequestException('This quotation has expired. Ask the laboratory for a new one.');

    const done = await this.prisma.$transaction(async (tx: any) => {
      const moved = await tx.testingRequest.updateMany({ where: { id, requesterId: buyerId, status: 'QUOTED', currentQuoteId: q.id }, data: { status: 'ASSIGNED', fee: q.total, approvedAt: new Date() } });
      if (!moved.count) return false;
      await tx.testingQuote.updateMany({ where: { id: q.id, status: 'SENT' }, data: { status: 'APPROVED', respondedAt: new Date(), respondedById: buyerId, responseNote: dto.note?.trim() || null } });
      return true;
    });
    if (!done) throw new BadRequestException('This quotation was already answered or changed. Refresh and try again.');
    const buyer = await this.actorName(buyerId);
    await this.event(id, 'QUOTED', 'ASSIGNED', buyerId, 'BUYER', buyer, dto.note?.trim() || `Buyer approved quotation v${q.version}`, { version: q.version });
    await recordAudit(this.prisma, buyerId, 'TESTING_QUOTE_APPROVED', 'TestingRequest', id, { version: q.version });
    await this.notifications.notify({ userId: r.agencyId, type: NotificationType.TESTING_UPDATE, title: `Quotation approved - ${r.requestNumber}`, body: 'The buyer approved your quotation. Please arrange the sample collection.', data: destination('/testing-portal', { entityType: 'testing', entityId: id }) });
    if (r.sellerId) await this.notifications.notify({ userId: r.sellerId, type: NotificationType.TESTING_UPDATE, title: 'Quality test confirmed', body: 'The test on your product is confirmed. Please have the sample ready at the agreed location and time.', data: destination('/seller', { tab: 'testing', entityType: 'testing', entityId: id }) });
    return this.buyerView(id, buyerId);
  }

  async reject(buyerId: string, id: string, dto: QuoteRejectDto) {
    await this.expireStale({ requesterId: buyerId, requestId: id });
    const r = await this.loadForBuyer(buyerId, id);
    if (r.status !== 'QUOTED') throw new BadRequestException('There is no open quotation to reject');
    const reason = (dto.reason ?? '').trim();
    if (reason.length < 3) throw new BadRequestException('Please tell the laboratory why (for example the price is too high)');
    const q = await this.currentQuote(r);
    this.assertSeen(q, dto.quoteId);
    const done = await this.prisma.$transaction(async (tx: any) => {
      const moved = await tx.testingRequest.updateMany({ where: { id, requesterId: buyerId, status: 'QUOTED', currentQuoteId: q.id }, data: { status: 'QUOTE_REJECTED' } });
      if (!moved.count) return false;
      await tx.testingQuote.updateMany({ where: { id: q.id, status: 'SENT' }, data: { status: 'REJECTED', respondedAt: new Date(), respondedById: buyerId, responseNote: reason } });
      return true;
    });
    if (!done) throw new BadRequestException('This quotation was already answered or changed. Refresh and try again.');
    const buyer = await this.actorName(buyerId);
    await this.event(id, 'QUOTED', 'QUOTE_REJECTED', buyerId, 'BUYER', buyer, reason, { version: q.version });
    await recordAudit(this.prisma, buyerId, 'TESTING_QUOTE_REJECTED', 'TestingRequest', id, { version: q.version });
    await this.notifications.notify({ userId: r.agencyId, type: NotificationType.TESTING_UPDATE, title: `Quotation declined - ${r.requestNumber}`, body: `The buyer declined your quotation. Reason: ${reason}. You can send a revised one.`, data: destination('/testing-portal', { entityType: 'testing', entityId: id }) });
    return this.buyerView(id, buyerId);
  }

  // Buyer cancels before the test is approved (extends the M3 cancel, which only covered AWAITING_SELLER).
  async cancel(buyerId: string, id: string, comment?: string) {
    await this.expireStale({ requesterId: buyerId, requestId: id });
    const r = await this.loadForBuyer(buyerId, id);
    if (!BUYER_CANCELLABLE.includes(r.status)) throw new BadRequestException('This request can no longer be cancelled here');
    const done = await this.prisma.testingRequest.updateMany({ where: { id, requesterId: buyerId, status: { in: BUYER_CANCELLABLE } }, data: { status: 'CANCELLED' } });
    if (!done.count) throw new BadRequestException('This request has already been answered');
    await this.prisma.testingQuote.updateMany({ where: { requestId: id, status: 'SENT' }, data: { status: 'WITHDRAWN', respondedAt: new Date() } });
    await this.event(id, r.status, 'CANCELLED', buyerId, 'BUYER', null, comment ?? null);
    if (r.sellerId) await this.notifications.notify({ userId: r.sellerId, type: NotificationType.TESTING_UPDATE, title: 'Test request cancelled', body: 'The buyer cancelled their test request.', data: destination('/seller', { tab: 'testing', entityType: 'testing', entityId: id }) });
    if (r.forwardedAt || !r.sellerId) await this.notifications.notify({ userId: r.agencyId, type: NotificationType.TESTING_UPDATE, title: `Request cancelled - ${r.requestNumber}`, body: 'The buyer cancelled this test request.', data: destination('/testing-portal', { entityType: 'testing', entityId: id }) });
    return { ok: true };
  }

  private async buyerView(id: string, buyerId: string) {
    const r: any = await this.prisma.testingRequest.findFirst({ where: { id, requesterId: buyerId } });
    const quotes: any[] = await this.prisma.testingQuote.findMany({ where: { requestId: id }, orderBy: { version: 'desc' } });
    return { id, status: r?.status, fee: r ? Number(r.fee) : 0, quotes: quotes.map((q) => this.view(q)) };
  }

  // Buyer, the quoting laboratory and staff only. The seller is refused with the same 404 as "no such request".
  async list(requestId: string, userId: string, role: string) {
    const r: any = await this.prisma.testingRequest.findUnique({ where: { id: requestId } });
    const staff = role === 'ADMIN' || role === 'MODERATOR';
    if (!r || !(staff || r.requesterId === userId || r.agencyId === userId)) throw new NotFoundException('Request not found');
    if (r.agencyId === userId && !staff && ['AWAITING_SELLER', 'SELLER_REJECTED'].includes(r.status)) throw new NotFoundException('Request not found');
    await this.expireStale({ requestId });
    const quotes: any[] = await this.prisma.testingQuote.findMany({ where: { requestId }, orderBy: { version: 'desc' } });
    return quotes.map((q) => this.view(q));
  }
}
