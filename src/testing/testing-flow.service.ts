import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { IsString, IsOptional, IsArray, IsUUID, IsDateString, IsBoolean, IsNumber, Min, MaxLength, ArrayMinSize, ArrayMaxSize } from 'class-validator';
import { NotificationType, SampleMethod } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { recordAudit } from '../common/utils/audit.util';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { destination } from '../notifications/destinations';
import { cropCategoryFor } from './crop-category.util';
import { SAMPLE_TRANSPORTER, SampleArrangementDto, resolveSampleArrangement } from './sample-arrangement.util';
import { SAMPLE_TRANSPORT, sellerTransport } from './sample-transport.util';
import { sellerSafeStatus, sellerSafeEvents } from './testing-status.util';

// Milestone 3 — buyer asks for a quality test on a specific listing.
//   AWAITING_SELLER --(seller accepts)--> REQUESTED (now visible to the laboratory)
//                   \--(seller rejects)--> SELLER_REJECTED   (buyer notified, lab never sees it)
//                   \--(buyer cancels)---> CANCELLED
// Nothing here ever returns a laboratory price to the seller: the seller views are
// built by `sellerView()` from an explicit allow-list, never by spreading the row.

export class CreateProductTestDto extends SampleArrangementDto {
  @IsUUID() productId: string;
  @IsUUID() cropId: string;
  @IsOptional() @IsUUID() stageId?: string;
  @IsString() agencyId: string; // TestingAgencyProfile.userId
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @IsUUID('all', { each: true }) metricIds: string[];
  @IsString() @MaxLength(300) sampleLocation: string;
  @IsDateString() preferredDate: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @IsOptional() @IsBoolean() shareResultsWithSeller?: boolean; // Milestone 4B: buyer opt-in (default off)
  clientRequestId?: string;
}
export class SellerAcceptDto {
  @IsBoolean() availabilityConfirmed: boolean;
  @IsOptional() @IsNumber() @Min(0) availableQty?: number;
  @IsOptional() @IsString() @MaxLength(300) location?: string;   // alternative location
  @IsOptional() @IsDateString() scheduledDate?: string;          // alternative date/time
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
export class SellerRejectDto { @IsString() @MaxLength(500) reason: string; }

const nameOf = (u: any) => u?.profile?.fullName || u?.fullName || 'User';

@Injectable()
export class TestingFlowService {
  constructor(private readonly prisma: PrismaService, private readonly notifications: NotificationsService) {}

  // ── history ───────────────────────────────────────────────────────────────
  async recordEvent(r: { requestId: string; from?: string | null; to: string; actorId?: string | null; actorRole: string; actorName?: string | null; comment?: string | null; attachments?: any }) {
    await this.prisma.testingStatusEvent.create({
      data: { requestId: r.requestId, fromStatus: r.from ?? null, toStatus: r.to, actorId: r.actorId ?? null, actorRole: r.actorRole, actorName: r.actorName ?? null, comment: r.comment ?? null, attachments: r.attachments ?? undefined },
    });
  }

  async history(requestId: string, userId: string, role: string) {
    const req = await this.prisma.testingRequest.findUnique({ where: { id: requestId } });
    if (!req) throw new NotFoundException('Request not found');
    const isAdmin = role === 'ADMIN' || role === 'MODERATOR';
    const isBuyer = req.requesterId === userId, isSeller = req.sellerId === userId, isLab = req.agencyId === userId;
    if (!(isAdmin || isBuyer || isSeller || isLab)) throw new ForbiddenException('Access denied');
    // The laboratory only sees the trail from the moment the request reached it.
    const events = await this.prisma.testingStatusEvent.findMany({ where: { requestId }, orderBy: { createdAt: 'asc' } });
    let visible = isLab && !isAdmin ? events.filter((e: any) => e.toStatus !== 'AWAITING_SELLER' && e.toStatus !== 'SELLER_REJECTED') : events;
    // Milestone 4A: the seller never sees the quotation steps (they carry commercial information).
    if (isSeller && !isAdmin && !isBuyer && !isLab) visible = sellerSafeEvents(events as any[]);
    return visible.map((e: any) => ({ id: e.id, from: e.fromStatus, to: e.toStatus, actorRole: e.actorRole, actorName: e.actorName, comment: e.comment, attachments: e.attachments ?? null, at: e.createdAt }));
  }

  // ── buyer: what can I test and where? (no prices anywhere) ──────────────────
  async options(productId: string, cropId?: string, stageId?: string) {
    const product = await this.prisma.product.findUnique({ where: { id: productId }, include: { riceDetails: true } });
    if (!product || product.status !== 'ACTIVE') throw new NotFoundException('Listing not found');
    // Listings can carry a category slug the catalogue does not use verbatim (e.g. "paddy" for the Rice crop),
    // so match on the aliased slug and treat any listing with rice details as rice.
    const category = cropCategoryFor(product.category, !!product.riceDetails);
    const include: any = { stages: { where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }] } };
    const order = [{ sortOrder: 'asc' }, { name: 'asc' }] as any;
    let crops: any[] = await this.prisma.crop.findMany({
      where: { isActive: true, OR: [{ categorySlug: category }, { categorySlug: null }] },
      orderBy: order, include,
    });
    // Last resort so the dropdown is never empty while the catalogue has active crops.
    if (!crops.length) crops = await this.prisma.crop.findMany({ where: { isActive: true }, orderBy: order, include });
    // A crop linked to the listing's category is preferred; unlinked crops only when nothing is linked.
    const linked = crops.filter((c: any) => c.categorySlug === category);
    const candidates = (linked.length ? linked : crops).map((c: any) => ({ id: c.id, name: c.name, slug: c.slug, stages: c.stages.map((s: any) => ({ id: s.id, name: s.name })) }));
    const out: any = {
      product: { id: product.id, name: product.name, variety: product.riceDetails?.variety ?? null, stage: product.riceDetails?.stage ?? null, quantity: product.quantity, unit: product.unit, city: product.locationCity },
      crops: candidates, labs: [] as any[],
    };
    if (!cropId) return out;
    if (!candidates.some((c: any) => c.id === cropId)) throw new BadRequestException('That crop does not match this listing');
    const services = await this.prisma.labTestService.findMany({
      where: { cropId, isActive: true, metric: { status: 'APPROVED', isActive: true } },
      include: { metric: true },
    });
    const usable = services.filter((s: any) => !stageId || s.stageId === null || s.stageId === stageId);
    const byLab = new Map<string, Map<string, any>>();
    for (const s of usable) {
      const m = byLab.get(s.agencyId) ?? new Map();
      m.set(s.metricId, { id: s.metric.id, name: s.metric.name, unit: s.metric.unit, valueType: s.metric.valueType });
      byLab.set(s.agencyId, m);
    }
    if (byLab.size) {
      const labs = await this.prisma.testingAgencyProfile.findMany({ where: { userId: { in: [...byLab.keys()] }, isActive: true } });
      out.labs = labs.map((l: any) => ({
        agencyId: l.userId, name: l.name, city: l.city, province: l.province, sampleAddress: l.sampleAddress ?? null, gpsCoordinates: l.gpsCoordinates ?? null, isVerified: l.isVerified, rating: l.rating,
        metrics: [...byLab.get(l.userId)!.values()],
      })).sort((a: any, b: any) => Number(b.isVerified) - Number(a.isVerified) || b.metrics.length - a.metrics.length);
    }
    return out;
  }

  // ── buyer: submit ────────────────────────────────────────────────────────
  async create(buyerId: string, dto: CreateProductTestDto) {
    if (dto.clientRequestId) {
      const replay = await this.prisma.testingRequest.findFirst({ where: { requesterId: buyerId, clientRequestId: dto.clientRequestId } });
      if (replay) return this.buyerView(replay);
    }
    const product = await this.prisma.product.findUnique({ where: { id: dto.productId }, include: { riceDetails: true } });
    if (!product || product.status !== 'ACTIVE') throw new NotFoundException('Listing not found');
    if (product.sellerId === buyerId) throw new BadRequestException('You cannot request a test on your own listing');
    const when = new Date(dto.preferredDate);
    if (Number.isNaN(when.getTime()) || when.getTime() < Date.now()) throw new BadRequestException('Choose a sample collection date and time in the future');

    const opts = await this.options(dto.productId, dto.cropId, dto.stageId);
    const lab = opts.labs.find((l: any) => l.agencyId === dto.agencyId);
    if (!lab) throw new BadRequestException('That laboratory does not offer tests for this crop');
    const metricIds = Array.from(new Set(dto.metricIds));
    const chosen = metricIds.map((id) => lab.metrics.find((m: any) => m.id === id));
    if (chosen.some((m) => !m)) throw new BadRequestException('One or more selected tests are not offered by this laboratory');

    const crop = opts.crops.find((c: any) => c.id === dto.cropId);
    const stage = dto.stageId ? crop.stages.find((s: any) => s.id === dto.stageId) : null;
    if (dto.stageId && !stage) throw new BadRequestException('That stage does not belong to this crop');

    const arrangement = await resolveSampleArrangement(this.prisma, dto);
    const snapshot = {
      name: product.name, variety: product.riceDetails?.variety ?? null, category: product.category, crop: crop.name,
      unit: product.unit, listedQuantity: product.quantity, listingRef: product.id, city: product.locationCity,
    };
    const created = await this.prisma.$transaction(async (tx: any) => {
      const row = await tx.testingRequest.create({
        data: {
          requestNumber: `TMP-${randomUUID()}`, clientRequestId: dto.clientRequestId || null,
          requesterId: buyerId, agencyId: dto.agencyId, sellerId: product.sellerId, productId: product.id,
          cropId: crop.id, stageName: stage?.name ?? product.riceDetails?.stage ?? null,
          servicesRequested: chosen.map((m: any) => m.name), requestedMetrics: chosen,
          productSnapshot: snapshot, sampleLocation: dto.sampleLocation, scheduledDate: when,
          ...arrangement,
          proposedLocation: dto.sampleLocation, proposedDate: when, notes: dto.notes,
          shareResultsWithSeller: !!dto.shareResultsWithSeller, resultsSharedAt: dto.shareResultsWithSeller ? new Date() : null,
          fee: 0, // the laboratory's quotation (Milestone 4) replaces the old formula
          status: 'AWAITING_SELLER',
        },
      });
      return tx.testingRequest.update({ where: { id: row.id }, data: { requestNumber: formatDocumentNumber('TST', row.requestSeq, row.createdAt) } });
    });
    const buyer = await this.prisma.user.findUnique({ where: { id: buyerId }, select: { profile: { select: { fullName: true } } } });
    await this.recordEvent({ requestId: created.id, to: 'AWAITING_SELLER', actorId: buyerId, actorRole: 'BUYER', actorName: nameOf(buyer), comment: dto.notes ?? null });
    await recordAudit(this.prisma, buyerId, 'TESTING_REQUEST_CREATED', 'TestingRequest', created.id, { productId: product.id, agencyId: dto.agencyId });
    await this.notifications.notify({
      userId: product.sellerId, type: NotificationType.TESTING_UPDATE,
      title: 'Quality test requested on your listing',
      body: `${nameOf(buyer)} wants a quality test on "${product.name}". Please confirm availability and the sample collection arrangements.`,
      data: destination('/seller', { tab: 'testing', entityType: 'testing', entityId: created.id }),
    });
    return this.buyerView(created);
  }

  // ── laboratory: how it will collect a sample it arranges ─────────────────
  // Allowed until the sample is collected, and only while no transport is booked for it.
  async setSampleMethod(labId: string, id: string, method: SampleMethod) {
    const r = await this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT "id" FROM "testing_requests" WHERE "id" = ${id} FOR UPDATE`; // same lock as a transport booking
      const t = await tx.testingRequest.findUnique({ where: { id } });
      if (!t || t.agencyId !== labId || ['AWAITING_SELLER', 'SELLER_REJECTED'].includes(t.status)) throw new NotFoundException('Request not found');
      if (t.sampleArrangedBy !== 'LAB') throw new BadRequestException('The requester arranges this sample');
      if (!['REQUESTED', 'QUOTED', 'QUOTE_REJECTED', 'QUOTE_EXPIRED', 'ASSIGNED'].includes(t.status)) throw new BadRequestException('The sample arrangement can no longer be changed');
      if (t.sampleMethod === method) return null;
      const booked = await tx.transportRequest.findFirst({ where: { testingRequestId: id, status: { not: 'CANCELLED' } } });
      if (booked) throw new BadRequestException('Cancel the sample transport request first');
      await tx.testingRequest.update({ where: { id }, data: { sampleMethod: method } });
      return t;
    });
    if (!r) return { id, sampleMethod: method };
    const lab = await this.prisma.testingAgencyProfile.findUnique({ where: { userId: labId } });
    const name = lab?.name ?? 'The laboratory';
    const text = method === 'SELF' ? 'will collect the sample with its own staff' : 'will use a transport service to collect the sample';
    await this.recordEvent({ requestId: id, from: r.status, to: r.status, actorId: labId, actorRole: 'LAB', actorName: name, comment: `The laboratory ${text}` });
    const target = { tab: 'testing', entityType: 'testing' as const, entityId: id };
    for (const [userId, route] of [[r.requesterId, '/buyer'], [r.sellerId, '/seller']] as const) {
      if (userId) await this.notifications.notify({ userId, type: NotificationType.TESTING_UPDATE, title: `Sample collection - ${r.requestNumber}`, body: `${name} ${text}.`, data: destination(route, target) });
    }
    return { id, sampleMethod: method };
  }

  // ── seller ────────────────────────────────────────────────────────────────
  // Explicit allow-list. NO fee, paymentStatus, quotation or report fields - ever.
  private sellerView(r: any) {
    return {
      id: r.id, requestNumber: r.requestNumber, status: sellerSafeStatus(r.status), createdAt: r.createdAt,
      product: r.productSnapshot ?? null, productId: r.productId, stage: r.stageName,
      metrics: (r.requestedMetrics ?? []).map((m: any) => ({ name: m.name, unit: m.unit ?? null })),
      buyer: { name: nameOf(r.requester), city: r.requester?.profile?.city ?? null },
      laboratory: r.agency ? { name: r.agency.name, city: r.agency.city } : null,
      sampleArrangement: r.sampleArrangedBy ? { arrangedBy: r.sampleArrangedBy, method: r.sampleMethod, transporter: r.sampleTransporter?.companyName ?? null } : null,
      sampleTransport: sellerTransport(r.transportRequests),
      proposed: { location: r.proposedLocation, date: r.proposedDate },
      confirmed: r.sellerRespondedAt && r.status !== 'SELLER_REJECTED' ? { location: r.sampleLocation, date: r.scheduledDate, availableQty: r.sellerAvailableQty, note: r.sellerNote } : null,
      rejectReason: r.status === 'SELLER_REJECTED' ? r.sellerRejectReason : null,
      buyerNotes: r.notes ?? null,
      // Milestone 4B: results only when the buyer opted in and the lab has submitted. Never fees, quotes or the report notes.
      resultsShared: !!r.shareResultsWithSeller,
      results: r.shareResultsWithSeller && r.status === 'COMPLETED' ? { completedAt: r.completedAt ?? null, hasReportFile: !!r.reportFileKey, version: r._count?.reports || 1, metrics: (r.results ?? []).map((x: any) => ({ name: x.name, unit: x.unit ?? null, value: x.value, remark: x.remark ?? null })) } : null,
    };
  }
  private readonly sellerInclude = { _count: { select: { reports: true } }, requester: { select: { profile: { select: { fullName: true, city: true } } } }, agency: { select: { name: true, city: true } }, sampleTransporter: SAMPLE_TRANSPORTER, transportRequests: SAMPLE_TRANSPORT };

  async sellerList(sellerId: string) {
    const rows = await this.prisma.testingRequest.findMany({ where: { sellerId }, include: this.sellerInclude, orderBy: { createdAt: 'desc' } });
    return rows.map((r: any) => this.sellerView(r));
  }
  async sellerGet(sellerId: string, id: string) {
    const r = await this.prisma.testingRequest.findFirst({ where: { id, sellerId }, include: this.sellerInclude });
    if (!r) throw new NotFoundException('Request not found');
    return this.sellerView(r);
  }

  private async loadForSeller(sellerId: string, id: string) {
    const r = await this.prisma.testingRequest.findFirst({ where: { id, sellerId }, include: this.sellerInclude });
    if (!r) throw new NotFoundException('Request not found');
    if (r.status !== 'AWAITING_SELLER') throw new BadRequestException('This request has already been answered or cancelled');
    return r;
  }

  async accept(sellerId: string, id: string, dto: SellerAcceptDto) {
    const r = await this.loadForSeller(sellerId, id);
    if (!dto.availabilityConfirmed) throw new BadRequestException('Confirm that the product is available for sampling, or reject the request');
    const product = await this.prisma.product.findUnique({ where: { id: r.productId! } });
    if (!product || product.status !== 'ACTIVE') throw new BadRequestException('This listing is no longer active. Reject the request instead.');
    let date = r.scheduledDate as Date | null;
    if (dto.scheduledDate) {
      date = new Date(dto.scheduledDate);
      if (Number.isNaN(date.getTime()) || date.getTime() < Date.now()) throw new BadRequestException('Choose a date and time in the future');
    }
    const location = (dto.location ?? '').trim() || r.sampleLocation;
    // Single guarded update: two concurrent answers cannot both win.
    const done = await this.prisma.testingRequest.updateMany({
      where: { id, sellerId, status: 'AWAITING_SELLER' },
      data: { status: 'REQUESTED', sampleLocation: location, scheduledDate: date, sellerAvailableQty: dto.availableQty ?? null, sellerNote: dto.note?.trim() || null, sellerRespondedAt: new Date(), forwardedAt: new Date() },
    });
    if (!done.count) throw new BadRequestException('This request has already been answered or cancelled');
    const changed = location !== r.proposedLocation || (date?.getTime() ?? 0) !== (r.proposedDate?.getTime() ?? 0);
    const seller = await this.prisma.user.findUnique({ where: { id: sellerId }, select: { profile: { select: { fullName: true } } } });
    await this.recordEvent({ requestId: id, from: 'AWAITING_SELLER', to: 'REQUESTED', actorId: sellerId, actorRole: 'SELLER', actorName: nameOf(seller), comment: dto.note?.trim() || (changed ? 'Seller confirmed with an alternative location/time' : 'Seller confirmed availability and arrangements') });
    await recordAudit(this.prisma, sellerId, 'TESTING_REQUEST_SELLER_ACCEPTED', 'TestingRequest', id, { changed });
    await this.notifications.notify({
      userId: r.requesterId, type: NotificationType.TESTING_UPDATE, title: 'Seller confirmed your test request',
      body: `${nameOf(seller)} confirmed availability${changed ? ' and proposed a different location/time' : ''}. The request has been sent to the laboratory.`,
      data: destination('/buyer', { tab: 'testing', entityType: 'testing', entityId: id }),
    });
    await this.notifications.notify({
      userId: r.agencyId, type: NotificationType.TESTING_UPDATE, title: `New test request ${r.requestNumber}`,
      body: `A seller-confirmed request for ${(r.productSnapshot as any)?.name ?? 'a product'} is awaiting your review.`,
      data: destination('/testing-portal', { entityType: 'testing', entityId: id }),
    });
    return this.sellerGet(sellerId, id);
  }

  async reject(sellerId: string, id: string, dto: SellerRejectDto) {
    const r = await this.loadForSeller(sellerId, id);
    const reason = (dto.reason ?? '').trim();
    if (reason.length < 3) throw new BadRequestException('Please give a reason for rejecting');
    const done = await this.prisma.testingRequest.updateMany({
      where: { id, sellerId, status: 'AWAITING_SELLER' },
      data: { status: 'SELLER_REJECTED', sellerRejectReason: reason, sellerRespondedAt: new Date() },
    });
    if (!done.count) throw new BadRequestException('This request has already been answered or cancelled');
    const seller = await this.prisma.user.findUnique({ where: { id: sellerId }, select: { profile: { select: { fullName: true } } } });
    await this.recordEvent({ requestId: id, from: 'AWAITING_SELLER', to: 'SELLER_REJECTED', actorId: sellerId, actorRole: 'SELLER', actorName: nameOf(seller), comment: reason });
    await recordAudit(this.prisma, sellerId, 'TESTING_REQUEST_SELLER_REJECTED', 'TestingRequest', id, {});
    await this.notifications.notify({
      userId: r.requesterId, type: NotificationType.TESTING_UPDATE, title: 'Seller declined your test request',
      body: `Reason: ${reason}`, data: destination('/buyer', { tab: 'testing', entityType: 'testing', entityId: id }),
    });
    return this.sellerGet(sellerId, id);
  }

  // ── buyer ─────────────────────────────────────────────────────────────────
  private buyerView(r: any) {
    return { ...r, requestedMetrics: r.requestedMetrics ?? [], awaitingSeller: r.status === 'AWAITING_SELLER' };
  }

  async cancelByBuyer(buyerId: string, id: string, comment?: string) {
    const r = await this.prisma.testingRequest.findFirst({ where: { id, requesterId: buyerId } });
    if (!r) throw new NotFoundException('Request not found');
    if (r.status !== 'AWAITING_SELLER') throw new BadRequestException('Only requests still awaiting the seller can be cancelled here');
    const done = await this.prisma.testingRequest.updateMany({ where: { id, requesterId: buyerId, status: 'AWAITING_SELLER' }, data: { status: 'CANCELLED' } });
    if (!done.count) throw new BadRequestException('This request has already been answered');
    await this.recordEvent({ requestId: id, from: 'AWAITING_SELLER', to: 'CANCELLED', actorId: buyerId, actorRole: 'BUYER', comment: comment ?? null });
    if (r.sellerId) await this.notifications.notify({ userId: r.sellerId, type: NotificationType.TESTING_UPDATE, title: 'Test request cancelled', body: 'The buyer cancelled their test request.', data: destination('/seller', { tab: 'testing', entityType: 'testing', entityId: id }) });
    return { ok: true };
  }
}
