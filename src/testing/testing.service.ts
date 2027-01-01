// ─── TESTING SERVICE ──────────────────────────────────────────────────────────
import { Injectable, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TestingStatus, PaymentStatus, NotificationType, VehicleType } from '@prisma/client';
import { recordAudit } from '../common/utils/audit.util';
import { NotificationsService } from '../notifications/notifications.service';
import { IsString, IsNumber, IsOptional, IsArray, IsDateString, IsBoolean, IsIn, IsPositive, MinLength, Min, IsEnum, MaxLength, Matches } from 'class-validator';
import { StorageService } from '../common/storage/storage.service';
import { randomUUID } from 'crypto';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { resultsComplete } from './testing-results.service';
import { assertWebLink, reportSnapshot } from './testing-report.service';
import { hideDraftReport } from './testing-status.util';
import { GPS_OR_EMPTY } from '../common/utils/gps.util';
import { SAMPLE_TRANSPORTER, SampleArrangementDto, needsPickupAddress, resolveSampleArrangement } from './sample-arrangement.util';
import { withParties } from './testing-parties.util';
import { assertSampleTransport, notifySampleParties, SAMPLE_TRANSPORT, withSampleTransport } from './sample-transport.util';

// For the requester and the laboratory only, like the quotations (no storage key).
const LAB_INVOICES = {
  orderBy: { issuedAt: 'desc' as const },
  select: { id: true, invoiceNumber: true, requestId: true, status: true, version: true, lines: true, amount: true, dueDate: true, issuedAt: true, paymentReference: true, paymentNote: true, paymentRejectedNote: true, voidReason: true },
};
const SAMPLE_BOOKED = 'This sample already has a transport request. Cancel it before requesting another.';

import { destination } from '../notifications/destinations';
import { logisticsBlockReason, counterpartyOf, isOrderParty } from '../offers/order-logistics.util';
export class CreateTestingRequestDto extends SampleArrangementDto {
  @IsString() agencyId: string;
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsString() orderId?: string;
  @IsArray() @IsString({ each: true }) servicesRequested: string[];
  @IsOptional() @IsDateString() scheduledDate?: string;
  @IsOptional() @IsString() sampleLocation?: string;
  @IsOptional() @IsString() notes?: string;
  clientRequestId?: string; // set by the controller from the Idempotency-Key header
}

export class SubmitReportDto {
  // A report is a file uploaded earlier (POST …/report-file), a link, or
  // structured results — at least one is required (checked in the service).
  @IsOptional() @IsString() reportUrl?: string;
  @IsOptional() reportData?: any;
}

export class AgencyQueryDto {
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsString() province?: string;
  @IsOptional() @IsString() service?: string;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsNumber() @Min(1) page?: number = 1;
  @IsOptional() @IsNumber() @Min(1) limit?: number = 20;
}

export class RegisterAgencyDto {
  @IsString() name: string;
  @IsString() city: string;
  @IsString() province: string;
  @IsArray() @IsString({ each: true }) services: string[];
  @IsNumber() @Min(0) basePrice: number;
  @IsNumber() @Min(1) turnaroundHours: number;
  @IsOptional() @IsArray() @IsString({ each: true }) accreditations?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) coverageAreas?: string[];
  @IsOptional() @IsString() @MaxLength(300) sampleAddress?: string; // where samples are delivered; shown to requesters
  @IsOptional() @Matches(GPS_OR_EMPTY, { message: 'Map location must be in "latitude,longitude" format' }) gpsCoordinates?: string;
}

export class UpdateAgencyDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsString() province?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) services?: string[];
  @IsOptional() @IsNumber() @Min(0) basePrice?: number;
  @IsOptional() @IsNumber() @Min(1) turnaroundHours?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) accreditations?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) coverageAreas?: string[];
  @IsOptional() @IsString() @MaxLength(300) sampleAddress?: string; // where samples are delivered; shown to requesters
  @IsOptional() @Matches(GPS_OR_EMPTY, { message: 'Map location must be in "latitude,longitude" format' }) gpsCoordinates?: string;
}

// ─── TESTING REQUEST STATUS STATE MACHINE (Round 2, Milestone 7) ──────────────
// Previously PATCH /testing/requests/:id/status accepted *any* TestingStatus
// from *either* the requester or the agency, with zero transition rules.
// That meant a requester (buyer) could mark their own quality test
// COMPLETED directly — completely bypassing submitReport, the endpoint
// that's supposed to be the only legitimate way to complete a request
// (agency-only, and requires an actual report). COMPLETED is deliberately
// excluded from every transition below; it's rejected explicitly in
// updateStatus() with a message pointing at submitReport instead.
// Which report versions exist, without their content (GET /testing/requests/:id/reports returns that).
const REPORT_HEADS = { select: { version: true, submittedAt: true, amendmentReason: true }, orderBy: { version: 'desc' as const } };
type TestingParty = 'requester' | 'agency';
// Milestone 3: requests the laboratory must not see or act on yet / any more.
export const PRE_LAB_STATUSES: TestingStatus[] = ['AWAITING_SELLER' as TestingStatus, 'SELLER_REJECTED' as TestingStatus];
const TESTING_TRANSITIONS: Record<TestingStatus, { to: TestingStatus; allowedParties: TestingParty[] }[]> = {
  // Answered only through the seller endpoints (accept / reject) or the buyer's cancel endpoint.
  AWAITING_SELLER: [],
  SELLER_REJECTED: [],
  // Milestone 4A: quotation states are driven only by the quote endpoints (send / approve / reject /
  // decline / cancel). Legacy requests (no seller step) keep the old REQUESTED -> ASSIGNED shortcut;
  // for quoted requests updateStatus() refuses it - see QUOTE_FLOW_BLOCKED below.
  QUOTED: [],
  LAB_REJECTED: [],
  QUOTE_REJECTED: [],
  QUOTE_EXPIRED: [],
  [TestingStatus.REQUESTED]: [
    { to: TestingStatus.ASSIGNED, allowedParties: ['agency'] },
    { to: TestingStatus.CANCELLED, allowedParties: ['requester', 'agency'] },
  ],
  [TestingStatus.ASSIGNED]: [
    { to: TestingStatus.SAMPLE_COLLECTED, allowedParties: ['agency'] },
    { to: TestingStatus.CANCELLED, allowedParties: ['requester', 'agency'] },
  ],
  [TestingStatus.SAMPLE_COLLECTED]: [
    { to: TestingStatus.IN_PROGRESS, allowedParties: ['agency'] },
    { to: TestingStatus.CANCELLED, allowedParties: ['agency'] },
  ],
  [TestingStatus.IN_PROGRESS]: [
    { to: TestingStatus.CANCELLED, allowedParties: ['agency'] },
  ],
  [TestingStatus.COMPLETED]: [],
  [TestingStatus.CANCELLED]: [],
};

@Injectable()
export class TestingService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService, private storage: StorageService) {}

  // Admin: delist a testing agency without touching the underlying account
  private async labProfile(id: string) {
    try { return await this.prisma.testingAgencyProfile.findUnique({ where: { userId: id } }); } catch { return null; }
  }
  private async labName(id: string): Promise<string | null> { return (await this.labProfile(id))?.name ?? null; }
  // P2025 = the row no longer had the expected status when the guarded update ran.
  private changed<T>(update: Promise<T>): Promise<T> {
    return update.catch((err: any) => { throw err?.code === 'P2025' ? new BadRequestException('This request changed. Refresh and try again.') : err; });
  }

  async adminSetActive(agencyId: string, isActive: boolean, actorId?: string) {
    const agency = await this.prisma.testingAgencyProfile.findUnique({ where: { id: agencyId } });
    if (!agency) throw new NotFoundException('Testing agency not found');
    const res = await this.prisma.testingAgencyProfile.update({ where: { id: agencyId }, data: { isActive } });
    await recordAudit(this.prisma, actorId, isActive ? 'testing_agency_relisted' : 'testing_agency_delisted', 'testing_agency', agencyId);
    return res;
  }

  // Admin: mark a testing agency as verified/unverified — a trust signal
  // shown to buyers, separate from isActive (listed/delisted). Round 2,
  // Milestone 6: this mirrors WarehouseService.adminVerify, which
  // existed for warehouses but had no equivalent here or on
  // TransportService, despite TestingAgencyProfile/TransportProfile
  // both already having an `isVerified` column (used in this file's own
  // findAllAgencies sort order below) with no way to ever set it true.
  async adminVerify(agencyId: string, verified: boolean, actorId?: string) {
    const agency = await this.prisma.testingAgencyProfile.findUnique({ where: { id: agencyId } });
    if (!agency) throw new NotFoundException('Testing agency not found');
    const res = await this.prisma.testingAgencyProfile.update({ where: { id: agencyId }, data: { isVerified: verified } });
    await recordAudit(this.prisma, actorId, verified ? 'testing_agency_verified' : 'testing_agency_unverified', 'testing_agency', agencyId);
    return res;
  }

  // Admin: see ALL agencies including delisted ones (the public findAllAgencies
  // below only ever returns isActive:true, so admins need their own view to
  // find and relist a previously-delisted agency).
  async adminFindAll() {
    return this.prisma.testingAgencyProfile.findMany({
      include: { user: { select: { profile: { select: { fullName: true } } } } },
      orderBy: { name: 'asc' },
    });
  }

  async findAllAgencies(query: AgencyQueryDto) {
    const where: any = { isActive: true };
    if (query.search) where.name = { contains: query.search, mode: 'insensitive' };
    if (query.province) where.province = { contains: query.province, mode: 'insensitive' };
    if (query.city) where.city = { contains: query.city, mode: 'insensitive' };
    if (query.service) where.services = { has: query.service };

    const page = query.page || 1;
    const limit = Math.min(query.limit || 20, 100);

    const [data, total] = await Promise.all([
      this.prisma.testingAgencyProfile.findMany({
        where,
        include: { _count: { select: { requests: true } } },
        orderBy: [{ isVerified: 'desc' }, { rating: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.testingAgencyProfile.count({ where }),
    ]);

    return { data, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  // Public page of one laboratory. Explicit allow-list; a delisted or suspended laboratory has no page.
  async getAgencyProfile(userId: string) {
    const agency = await this.prisma.testingAgencyProfile.findFirst({
      where: { userId, isActive: true, user: { isActive: true } },
      select: {
        id: true, userId: true, name: true, city: true, province: true, services: true, accreditations: true, coverageAreas: true,
        basePrice: true, turnaroundHours: true, sampleAddress: true, gpsCoordinates: true, isVerified: true, rating: true, reviewCount: true, createdAt: true,
      },
    });
    if (!agency) throw new NotFoundException('Laboratory not found');
    return agency;
  }

  async createRequest(requesterId: string, dto: CreateTestingRequestDto) {
    const agency = await this.prisma.testingAgencyProfile.findUnique({
      where: { userId: dto.agencyId },
    });
    if (!agency) throw new NotFoundException('Testing agency not found');

    if (!dto.servicesRequested || dto.servicesRequested.length === 0) {
      throw new BadRequestException('Select at least one service to test');
    }

    // Validate every requested service is actually offered by this agency
    const invalid = dto.servicesRequested.filter((s) => !agency.services.includes(s));
    if (invalid.length > 0) {
      throw new BadRequestException(`This agency does not offer: ${invalid.join(', ')}`);
    }

    // Milestone 5: this direct route no longer prices requests by formula and can no longer be used
    // to test someone else's listing (that must go through the seller-confirmation flow on the product
    // page). The lab now sends a quotation, exactly as in the product flow; the fee is set on approval.
    if (dto.productId) {
      const product: any = await this.prisma.product.findUnique({ where: { id: dto.productId }, select: { sellerId: true } });
      if (!product) throw new NotFoundException('Product not found');
      if (product.sellerId !== requesterId) {
        throw new BadRequestException("To test another seller's listing, use 'Request lab test' on the product page so the seller can confirm availability");
      }
    }
    // A test may only be linked to the requester's own order. Same answer for "no such order" and "not yours".
    if (dto.orderId) {
      const order: any = await this.prisma.order.findUnique({ where: { id: dto.orderId }, select: { buyerId: true, sellerId: true } });
      if (!order || !isOrderParty(order, requesterId)) throw new NotFoundException('Order not found');
    }
    const fee = 0;
    const requestedMetrics = dto.servicesRequested.map((name) => ({ id: name, name, unit: null, valueType: null }));

    if (dto.clientRequestId) {
      const replay = await this.prisma.testingRequest.findFirst({
        where: { requesterId, clientRequestId: dto.clientRequestId },
        include: { agency: { include: { user: { select: { profile: { select: { fullName: true } } } } } } },
      });
      if (replay) return replay;
    }
    const arrangement = await resolveSampleArrangement(this.prisma, dto);
    if (needsPickupAddress(arrangement as SampleArrangementDto) && (dto.sampleLocation ?? '').trim().length < 3) {
      throw new BadRequestException('Enter the address the sample will be collected from');
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
    const row = await tx.testingRequest.create({
      data: {
        requestNumber: `TMP-${randomUUID()}`,
        clientRequestId: dto.clientRequestId || null,
        requesterId,
        agencyId: dto.agencyId,
        productId: dto.productId,
        orderId: dto.orderId,
        servicesRequested: dto.servicesRequested,
        scheduledDate: dto.scheduledDate ? new Date(dto.scheduledDate) : null,
        fee,
        requestedMetrics,
        sampleLocation: dto.sampleLocation,
        ...arrangement,
        notes: dto.notes,
        status: TestingStatus.REQUESTED,
      },
    });
    return tx.testingRequest.update({
      where: { id: row.id },
      data: { requestNumber: formatDocumentNumber('TST', row.requestSeq, row.createdAt) },
      include: { agency: { include: { user: { select: { profile: { select: { fullName: true } } } } } } },
    });
      });
    } catch (err: any) {
      if (err?.code === 'P2002' && dto.clientRequestId) {
        const replay = await this.prisma.testingRequest.findFirst({
          where: { requesterId, clientRequestId: dto.clientRequestId },
          include: { agency: { include: { user: { select: { profile: { select: { fullName: true } } } } } } },
        });
        if (replay) return replay;
      }
      throw err;
    }
  }

  // ─── OPERATOR SELF-SERVICE ──────────────────────────────────────────────
  // Mirrors the pattern warehouse operators already have (register once,
  // manage from a dashboard) — testing agencies never had a self-registration
  // path before, so there was no way to reach the "my agency" data below.
  async registerAgency(userId: string, dto: RegisterAgencyDto) {
    const existing = await this.prisma.testingAgencyProfile.findUnique({ where: { userId } });
    if (existing) throw new BadRequestException('You already have a testing agency profile');

    return this.prisma.testingAgencyProfile.create({
      data: { userId, ...dto } as any,
    });
  }

  async getMyAgency(userId: string) {
    const agency = await this.prisma.testingAgencyProfile.findUnique({ where: { userId } });
    if (!agency) throw new NotFoundException('No testing agency profile found');

    const [requests, total, pending, completed] = await Promise.all([
      this.prisma.testingRequest.findMany({
        where: { agencyId: userId, status: { notIn: PRE_LAB_STATUSES } },
        include: {
          requester: { select: { profile: { select: { fullName: true, city: true } } } },
          quotes: { orderBy: { version: 'desc' } }, // the laboratory's own quotation history
          invoices: LAB_INVOICES,
          reports: REPORT_HEADS,
          sampleTransporter: SAMPLE_TRANSPORTER,
          transportRequests: SAMPLE_TRANSPORT,
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      this.prisma.testingRequest.count({ where: { agencyId: userId, status: { notIn: PRE_LAB_STATUSES } } }),
      this.prisma.testingRequest.count({ where: { agencyId: userId, status: { in: ['REQUESTED', 'ASSIGNED', 'SAMPLE_COLLECTED', 'IN_PROGRESS'] as any } } }),
      this.prisma.testingRequest.count({ where: { agencyId: userId, status: 'COMPLETED' as any } }),
    ]);

    return {
      agency,
      stats: { totalRequests: total, pendingRequests: pending, completedRequests: completed },
      recentRequests: requests.map(withSampleTransport),
    };
  }

  async updateMyAgency(userId: string, dto: UpdateAgencyDto) {
    const existing = await this.prisma.testingAgencyProfile.findUnique({ where: { userId } });
    if (!existing) throw new NotFoundException('No testing agency profile found');
    return this.prisma.testingAgencyProfile.update({ where: { userId }, data: dto as any });
  }

  async getMyRequests(userId: string, role: 'requester' | 'agency') {
    const where = role === 'requester' ? { requesterId: userId } : { agencyId: userId, status: { notIn: PRE_LAB_STATUSES } };
    const rows = await this.prisma.testingRequest.findMany({
      where,
      include: {
        requester: { select: { profile: { select: { fullName: true, city: true } } } },
        agency: { select: { name: true, city: true, sampleAddress: true, gpsCoordinates: true, user: { select: { profile: { select: { fullName: true } } } } } },
        sampleTransporter: SAMPLE_TRANSPORTER,
        transportRequests: SAMPLE_TRANSPORT,
        // Milestone 4A: quotations go to the buyer and the quoting laboratory only (this list is never the seller's).
        quotes: { orderBy: { version: 'desc' } },
        invoices: LAB_INVOICES,
        reports: REPORT_HEADS,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (role !== 'requester') return rows.map(withSampleTransport);
    return (await withParties(this.prisma, rows)).map((r) => hideDraftReport(withSampleTransport(r) as any));
  }

  async submitReport(requestId: string, agencyId: string, dto: SubmitReportDto) {
    const request = await this.prisma.testingRequest.findUnique({ where: { id: requestId } });
    if (!request) throw new NotFoundException('Request not found');
    if (request.agencyId !== agencyId) throw new ForbiddenException('Not your request');
    if (PRE_LAB_STATUSES.includes(request.status)) throw new NotFoundException('Request not found');
    if (request.status === TestingStatus.CANCELLED) {
      throw new BadRequestException('Cannot submit a report for a cancelled request');
    }
    if (request.status === TestingStatus.COMPLETED) {
      throw new BadRequestException('A report has already been submitted for this request');
    }

    const quoteFlow = Array.isArray(request.requestedMetrics);
    if (quoteFlow) {
      // Milestone 4B: a seller-confirmed request is completed only from the testing stage, with a result for every test.
      if (request.status !== TestingStatus.IN_PROGRESS) throw new BadRequestException('Mark the request In progress (sample collected and testing started) before submitting the report');
      if (!resultsComplete(request)) throw new BadRequestException('Enter a result for every requested test before submitting the report');
    }
    const hasReport = quoteFlow || !!(dto.reportUrl?.trim() || request.reportFileKey || (dto.reportData && Object.keys(dto.reportData).length));
    if (!hasReport) {
      throw new BadRequestException('Attach the report file (or enter the results) before submitting');
    }
    assertWebLink(dto.reportUrl);
    const lab = await this.labProfile(agencyId);

    // Completing the request and storing version 1 of the report happen together or not at all. The status in `where`
    // means two submissions cannot both win, and the copy is taken from the row as it was completed.
    const done = await this.changed(this.prisma.$transaction(async (tx: any) => {
      const row = await tx.testingRequest.update({
        where: { id: requestId, status: request.status },
        data: {
          reportUrl: dto.reportUrl?.trim() || undefined,
          reportData: dto.reportData,
          status: TestingStatus.COMPLETED,
          completedAt: new Date(),
        },
      });
      await tx.testingReport.create({ data: { version: 1, ...reportSnapshot(row, lab) } });
      return row;
    }));
    try {
      await this.prisma.testingStatusEvent.create({ data: { requestId, fromStatus: request.status, toStatus: 'COMPLETED', actorId: agencyId, actorRole: 'LAB', actorName: await this.labName(agencyId), comment: 'Report submitted' } });
    } catch { /* history is best effort */ }
    try { await recordAudit(this.prisma, agencyId, 'TESTING_REPORT_SUBMITTED', 'TestingRequest', requestId, {}); } catch { /* best effort */ }
    // Milestone 4B: tell the seller only when the buyer opted in to share.
    if (request.sellerId && request.shareResultsWithSeller) {
      await this.notifications.notify({ userId: request.sellerId, type: NotificationType.TESTING_UPDATE, title: 'Test results shared with you', body: 'The quality test on your product is complete and the buyer shared the results with you.', data: destination('/seller', { tab: 'testing', entityType: 'testing', entityId: requestId }) });
    }
    await this.notifications.notify({
      userId: request.requesterId,
      type: NotificationType.TESTING_UPDATE,
      title: 'Your test report is ready',
      body: 'The testing agency has submitted the report for your request.',
      data: destination('/buyer', { tab: 'testing', entityType: 'testing', entityId: requestId }),
    });
    return done;
  }

  // The agency uploads the report document. It is stored under a permanent
  // key; downloads get a freshly signed link every time (the previous flow
  // had the agency paste a temporary link that expired after an hour).
  async uploadReportFile(requestId: string, agencyId: string, file: { filename?: string; originalname?: string } | undefined) {
    if (!file?.filename) throw new BadRequestException('Attach a PDF or image file');
    const request = await this.prisma.testingRequest.findUnique({ where: { id: requestId } });
    if (!request) throw new NotFoundException('Request not found');
    if (request.agencyId !== agencyId) throw new ForbiddenException('Not your request');
    if (PRE_LAB_STATUSES.includes(request.status)) throw new NotFoundException('Request not found');
    if (request.status === TestingStatus.CANCELLED) {
      throw new BadRequestException('This request was cancelled');
    }
    // Reports are final once submitted — replacing the file after the
    // requester was told it is ready would silently change their evidence.
    if (request.status === TestingStatus.COMPLETED) {
      throw new BadRequestException('The report was already submitted and can no longer be replaced');
    }
    // The status in `where`: a file arriving just after the report was submitted must not replace the submitted one.
    await this.changed(this.prisma.testingRequest.update({
      where: { id: requestId, status: request.status },
      data: { reportFileKey: file.filename, reportFileName: file.originalname || 'report' },
    }));
    try { await this.prisma.testingStatusEvent.create({ data: { requestId, fromStatus: request.status, toStatus: request.status, actorId: agencyId, actorRole: 'LAB', actorName: await this.labName(agencyId), comment: `Report file attached (${file.originalname || 'report'})` } }); } catch { /* best effort */ }
    return { message: 'File attached. Submit the report to finish.', fileName: file.originalname || 'report' };
  }

  async getReportFile(requestId: string, userId: string, role: string) {
    const request = await this.prisma.testingRequest.findUnique({ where: { id: requestId } });
    if (!request) throw new NotFoundException('Request not found');
    // Milestone 4B: the seller may download the report only after the buyer opted in and it is completed.
    const sellerOk = request.sellerId === userId && request.shareResultsWithSeller && request.status === TestingStatus.COMPLETED;
    const allowed = request.requesterId === userId || request.agencyId === userId || sellerOk || role === 'ADMIN' || role === 'MODERATOR';
    // Same 404 as "no file", so request ids can't be probed.
    if (!allowed || !request.reportFileKey) throw new NotFoundException('No report file found');
    // A requester only sees the file once the agency has submitted the report.
    if (request.requesterId === userId && request.status !== TestingStatus.COMPLETED) {
      throw new NotFoundException('No report file found');
    }
    const url = await this.storage.getPresignedUrl(request.reportFileKey, 600);
    return { url, fileName: request.reportFileName || 'report' };
  }

  async updateStatus(requestId: string, userId: string, status: TestingStatus, note?: string) {
    const request = await this.prisma.testingRequest.findUnique({ where: { id: requestId } });
    if (!request) throw new NotFoundException('Request not found');

    const party: TestingParty | null =
      request.agencyId === userId ? 'agency' : request.requesterId === userId ? 'requester' : null;
    if (!party) throw new ForbiddenException('Access denied');
    if (party === 'agency' && PRE_LAB_STATUSES.includes(request.status)) throw new NotFoundException('Request not found');

    if (status === TestingStatus.COMPLETED) {
      throw new BadRequestException(
        'A testing request can only be marked Completed by submitting a report (see POST /testing/requests/:id/report) — it cannot be set directly',
      );
    }

    // Milestone 4A: a request that came through the seller step is quoted, not assigned by hand.
    const quoted = Array.isArray(request.requestedMetrics);
    if (quoted && request.status === TestingStatus.REQUESTED && (status === TestingStatus.ASSIGNED || (party === 'agency' && status === TestingStatus.CANCELLED))) {
      throw new BadRequestException(
        status === TestingStatus.ASSIGNED
          ? 'Send a quotation first - the request is assigned once the buyer approves it'
          : 'Decline the request (with a reason) instead of cancelling it',
      );
    }
    const transition = TESTING_TRANSITIONS[request.status]?.find((t) => t.to === status);
    if (!transition) {
      throw new BadRequestException(`Testing request cannot move from ${request.status} to ${status}`);
    }
    if (!transition.allowedParties.includes(party)) {
      throw new ForbiddenException(
        `Only the ${transition.allowedParties.join(' or ')} can move this request from ${request.status} to ${status}`,
      );
    }

    // A cancelled test must not leave an unpaid invoice open. A reported or confirmed payment stays on record.
    const updated = await this.prisma.$transaction(async (tx: any) => {
      if (status === TestingStatus.CANCELLED) {
        await tx.labInvoice.updateMany({ where: { requestId, status: 'ISSUED' }, data: { status: 'VOID', voidedAt: new Date(), voidedById: userId, voidReason: 'The test was cancelled' } });
      }
      return tx.testingRequest.update({ where: { id: requestId }, data: { status } });
    });
    // Milestone 3: append-only trail (best effort: a history hiccup must not undo the transition)
    try {
      await this.prisma.testingStatusEvent.create({ data: { requestId, fromStatus: request.status, toStatus: status, actorId: userId, actorRole: party === 'agency' ? 'LAB' : 'BUYER', actorName: party === 'agency' ? await this.labName(userId) : null, comment: note?.trim() || null } });
    } catch { /* ignore */ }
    const other = party === 'agency' ? request.requesterId : request.agencyId;
    if (other) {
      await this.notifications.notify({
        userId: other,
        type: NotificationType.TESTING_UPDATE,
        title: `Testing request ${status.toLowerCase().replace('_', ' ')}`,
        body: `A testing request is now ${status.replace('_', ' ').toLowerCase()}.`,
        data: destination(party === 'agency' ? '/buyer' : '/testing-portal', { tab: party === 'agency' ? 'testing' : undefined, entityType: 'testing', entityId: requestId }),
      });
    }
    return party === 'requester' ? hideDraftReport(updated) : updated;
  }
}

// ─── TRANSPORT SERVICE ────────────────────────────────────────────────────────
const PHONE_RE = /^\+?[0-9][0-9\s-]{6,17}$/;

export class CreateTransportRequestDto {
  // Optional: send the request straight to one provider for a quote.
  @IsOptional() @IsString() providerId?: string;
  @IsString() pickupLocation: string;
  @IsString() pickupCity: string;
  @IsString() deliveryLocation: string;
  @IsString() deliveryCity: string;
  @IsOptional() @IsString() cargoDescription?: string;
  @IsOptional() @IsNumber() @Min(0) cargoWeightTons?: number;
  @IsOptional() @IsEnum(VehicleType) vehicleType?: VehicleType;
  @IsOptional() @IsDateString() requiredDate?: string;
  @IsOptional() @IsDateString() deliveryDeadline?: string;
  @IsOptional() @IsString() @MaxLength(100) commodity?: string;
  @IsOptional() @IsString() @MaxLength(100) cargoType?: string;
  @IsOptional() @IsString() @MaxLength(500) specialHandling?: string;
  @IsOptional() @IsString() @MaxLength(100) contactName?: string;
  @IsOptional() @IsString() @Matches(PHONE_RE, { message: 'Enter a valid contact phone number' }) contactPhone?: string;
  @IsOptional() @IsString() orderId?: string;
  // Lab improvements M4: this shipment carries the sample of a laboratory test.
  @IsOptional() @IsString() testingRequestId?: string;
  @IsOptional() @IsString() notes?: string;
  clientRequestId?: string; // set by the controller from the Idempotency-Key header
}

// "Book" now means: ask this provider to quote the request. The price is
// set by the provider's quote and fixed when the requester accepts it — the
// client can no longer dictate (or default to 0) the agreed price.
export class BookTransportDto {
  @IsString() requestId: string;
  @IsString() providerId: string;
  @IsOptional() @IsNumber() @Min(0) agreedPrice?: number; // ignored; kept so older clients don't break
}

export class TransportQueryDto {
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsString() pickupProvince?: string;
  @IsOptional() @IsString() deliveryProvince?: string;
  @IsOptional() @IsString() vehicleType?: string;
  @IsOptional() @IsNumber() @Min(1) page?: number = 1;
  @IsOptional() @IsNumber() @Min(1) limit?: number = 20;
}

export class RegisterProviderDto {
  @IsString() companyName: string;
  @IsArray() @IsString({ each: true }) vehicleTypes: string[];
  @IsNumber() @Min(0.1) maxCapacityTons: number;
  @IsArray() @IsString({ each: true }) coverageProvinces: string[];
  @IsNumber() @Min(0) pricePerKm: number;
  @IsOptional() @IsBoolean() hasGps?: boolean;
  @IsOptional() @IsBoolean() hasInsurance?: boolean;
  @IsOptional() @IsString() licenseNumber?: string;
}

export class UpdateProviderDto {
  @IsOptional() @IsString() companyName?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) vehicleTypes?: string[];
  @IsOptional() @IsNumber() @Min(0.1) maxCapacityTons?: number;
  @IsOptional() @IsArray() @IsString({ each: true }) coverageProvinces?: string[];
  @IsOptional() @IsNumber() @Min(0) pricePerKm?: number;
  @IsOptional() @IsBoolean() hasGps?: boolean;
  @IsOptional() @IsBoolean() hasInsurance?: boolean;
  @IsOptional() @IsString() licenseNumber?: string;
}

@Injectable()
export class TransportService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService) {}

  // Admin: delist a transport provider without touching the underlying account
  async adminSetActive(providerId: string, isActive: boolean, actorId?: string) {
    const provider = await this.prisma.transportProfile.findUnique({ where: { id: providerId } });
    if (!provider) throw new NotFoundException('Transport provider not found');
    const res = await this.prisma.transportProfile.update({ where: { id: providerId }, data: { isActive } });
    await recordAudit(this.prisma, actorId, isActive ? 'transport_relisted' : 'transport_delisted', 'transport', providerId);
    return res;
  }

  // Admin: mark a transport provider as verified/unverified — see
  // TestingService.adminVerify above for the full reasoning. Round 2,
  // Milestone 6.
  async adminVerify(providerId: string, verified: boolean, actorId?: string) {
    const provider = await this.prisma.transportProfile.findUnique({ where: { id: providerId } });
    if (!provider) throw new NotFoundException('Transport provider not found');
    const res = await this.prisma.transportProfile.update({ where: { id: providerId }, data: { isVerified: verified } });
    await recordAudit(this.prisma, actorId, verified ? 'transport_verified' : 'transport_unverified', 'transport', providerId);
    return res;
  }

  async adminFindAll() {
    return this.prisma.transportProfile.findMany({
      include: { user: { select: { profile: { select: { fullName: true } } } } },
      orderBy: { companyName: 'asc' },
    });
  }

  async findAllProviders(query: TransportQueryDto) {
    const where: any = { isActive: true };
    if (query.search) where.companyName = { contains: query.search, mode: 'insensitive' };
    if (query.pickupProvince) where.coverageProvinces = { has: query.pickupProvince };
    if (query.vehicleType) where.vehicleTypes = { has: query.vehicleType };

    const page = query.page || 1;
    const limit = Math.min(query.limit || 20, 100);

    const [data, total] = await Promise.all([
      this.prisma.transportProfile.findMany({
        where,
        include: {
          user: { select: { profile: { select: { fullName: true, city: true } } } },
          _count: { select: { requests: true } },
        },
        orderBy: [{ isVerified: 'desc' }, { rating: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.transportProfile.count({ where }),
    ]);

    return { data, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  // Public page of one transporter. Explicit allow-list (no licence number); delisted or suspended = no page.
  async getProviderProfile(userId: string) {
    const provider = await this.prisma.transportProfile.findFirst({
      where: { userId, isActive: true, user: { isActive: true } },
      select: {
        id: true, userId: true, companyName: true, vehicleTypes: true, maxCapacityTons: true, coverageProvinces: true, pricePerKm: true,
        hasGps: true, hasInsurance: true, isVerified: true, rating: true, reviewCount: true, createdAt: true,
      },
    });
    if (!provider) throw new NotFoundException('Transporter not found');
    return provider;
  }

  private async assertProvider(providerUserId: string) {
    const provider = await this.prisma.transportProfile.findUnique({ where: { userId: providerUserId } });
    if (!provider || !provider.isActive) throw new NotFoundException('Transport provider not found');
    return provider;
  }

  private async notifyProvider(request: { id: string; pickupCity: string; deliveryCity: string }, providerId: string) {
    await this.notifications.notify({
      userId: providerId,
      type: NotificationType.TRANSPORT_UPDATE,
      title: 'New transport request — quote needed',
      body: `${request.pickupCity} → ${request.deliveryCity}. Open your portal to send a price.`,
      data: destination('/transport-portal', { tab: 'shipments', entityType: 'transport', entityId: request.id }),
    });
  }

  async createRequest(requesterId: string, dto: CreateTransportRequestDto) {
    if (dto.testingRequestId) {
      if (dto.orderId) throw new BadRequestException('A transport request is for a test sample or an order, not both');
      if (!dto.providerId) throw new BadRequestException('Choose a transporter for the sample');
    }
    if (dto.providerId) await this.assertProvider(dto.providerId);
    let linkedOrder: { buyerId: string; sellerId: string } | null = null;
    if (dto.orderId) {
      // an order can only be shipped by one of its own parties
      const order: any = await this.prisma.order.findUnique({ where: { id: dto.orderId }, select: { buyerId: true, sellerId: true, status: true } });
      if (!order) throw new NotFoundException('Order not found');
      if (order.buyerId !== requesterId && order.sellerId !== requesterId) throw new ForbiddenException('Not your order');
      // Milestone 4: only an accepted, open order can be shipped (an order awaiting acceptance or a closed one cannot).
      const blocked = logisticsBlockReason(order, 'TRANSPORT');
      if (blocked) throw new BadRequestException(blocked);
      linkedOrder = order;
    }
    if (dto.clientRequestId) {
      const replay = await this.prisma.transportRequest.findFirst({ where: { requesterId, clientRequestId: dto.clientRequestId } });
      if (replay) return replay;
    }
    // Contact defaults to the requester's own profile when not given.
    const requester = await this.prisma.user.findUnique({
  where: { id: requesterId },
  select: {
    phoneNumber: true,
    profile: {
      select: { fullName: true },
    },
  },
});

const requesterName = requester?.profile?.fullName ?? null;
const requesterPhone = requester?.phoneNumber ?? null;
    if (dto.deliveryDeadline && dto.requiredDate && new Date(dto.deliveryDeadline) < new Date(dto.requiredDate)) {
      throw new BadRequestException('The delivery deadline cannot be before the pickup date.');
    }
    let created;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        if (dto.testingRequestId) {
          await assertSampleTransport(tx, dto.testingRequestId, requesterId);
          if (await tx.transportRequest.findFirst({ where: { testingRequestId: dto.testingRequestId, status: { not: 'CANCELLED' } } })) {
            throw new BadRequestException(SAMPLE_BOOKED);
          }
        }
        const row = await tx.transportRequest.create({
          data: {
            requestNumber: `TMP-${randomUUID()}`,
            requesterId,
            providerId: dto.providerId,
            pickupLocation: dto.pickupLocation,
            pickupCity: dto.pickupCity,
            deliveryLocation: dto.deliveryLocation,
            deliveryCity: dto.deliveryCity,
            cargoDescription: dto.cargoDescription,
            cargoWeightTons: dto.cargoWeightTons,
            vehicleType: dto.vehicleType,
            requiredDate: dto.requiredDate ? new Date(dto.requiredDate) : null,
            deliveryDeadline: dto.deliveryDeadline ? new Date(dto.deliveryDeadline) : null,
            commodity: dto.commodity?.trim() || null,
            cargoType: dto.cargoType?.trim() || null,
            specialHandling: dto.specialHandling?.trim() || null,
            contactName: dto.contactName?.trim() || requesterName,
            contactPhone: dto.contactPhone?.trim() || requesterPhone,
            orderId: dto.orderId,
            testingRequestId: dto.testingRequestId || null,
            notes: dto.notes,
            clientRequestId: dto.clientRequestId || null,
          },
        });
        return tx.transportRequest.update({
          where: { id: row.id },
          data: { requestNumber: formatDocumentNumber('TRQ', row.requestSeq, row.createdAt) },
        });
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        if (dto.clientRequestId) {
          const replay = await this.prisma.transportRequest.findFirst({ where: { requesterId, clientRequestId: dto.clientRequestId } });
          if (replay) return replay;
        }
        if (dto.orderId) throw new BadRequestException('This order already has a transport request.');
        if (dto.testingRequestId) throw new BadRequestException(SAMPLE_BOOKED);
      }
      throw err;
    }
    if (dto.providerId) await this.notifyProvider(created, dto.providerId);
    await notifySampleParties(this.prisma, this.notifications, created, 'Transport requested for the sample of', `${created.pickupCity} → ${created.deliveryCity}. Waiting for the transporter to confirm.`);
    // The other party on the order should know transport was requested for it.
    const other = linkedOrder ? counterpartyOf(linkedOrder, requesterId) : null;
    if (other && dto.orderId) {
      await this.notifications.notify({
        userId: other,
        type: NotificationType.TRANSPORT_UPDATE,
        title: 'Transport requested for your order',
        body: `${created.requestNumber}: ${created.pickupCity} → ${created.deliveryCity}. Waiting for a transporter's quote.`,
        data: destination(other === (linkedOrder as any).sellerId ? '/seller' : '/buyer', { tab: 'orders', entityType: 'order', entityId: dto.orderId }),
      });
    }
    await recordAudit(this.prisma, requesterId, 'transport_request_created', 'transport', created.id, { requestNumber: created.requestNumber });
    return created;
  }

  // Sends (or re-sends) an existing request to a provider for a quote. No price is
  // set here - see TransportLifecycleService.propose / accept. Any open round with a
  // previous provider is withdrawn.
  async bookTransport(requesterId: string, dto: BookTransportDto) {
    await this.assertProvider(dto.providerId);
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "transport_requests" WHERE "id" = ${dto.requestId} FOR UPDATE`;
      const request = await tx.transportRequest.findUnique({ where: { id: dto.requestId } });
      if (!request) throw new NotFoundException('Transport request not found');
      if (request.requesterId !== requesterId) throw new ForbiddenException('Not your request');
      if (!['REQUESTED', 'QUOTED'].includes(request.status)) {
        throw new BadRequestException(`This request is already ${request.status.toLowerCase().replace('_', ' ')}`);
      }
      if (request.testingRequestId) await assertSampleTransport(tx, request.testingRequestId, requesterId);
      await tx.transportQuoteRound.updateMany({
        where: { requestId: dto.requestId, status: 'CURRENT' },
        data: { status: 'WITHDRAWN', respondedAt: new Date(), respondedById: requesterId },
      });
      return tx.transportRequest.update({
        where: { id: dto.requestId },
        data: { providerId: dto.providerId, status: 'REQUESTED', currentRoundId: null, quotedPrice: null, quoteNote: null, quotedAt: null, agreedPrice: null },
        include: { provider: { include: { user: { select: { profile: { select: { fullName: true } } } } } } },
      });
    });
    await this.notifyProvider(updated, dto.providerId);
    return updated;
  }

  // ─── OPERATOR SELF-SERVICE ──────────────────────────────────────────────
  async registerProvider(userId: string, dto: RegisterProviderDto) {
    const existing = await this.prisma.transportProfile.findUnique({ where: { userId } });
    if (existing) throw new BadRequestException('You already have a transport provider profile');

    return this.prisma.transportProfile.create({
      data: { userId, ...dto } as any,
    });
  }

  async getMyProvider(userId: string) {
    const provider = await this.prisma.transportProfile.findUnique({ where: { userId } });
    if (!provider) throw new NotFoundException('No transport provider profile found');

    const [requests, pending, delivered] = await Promise.all([
      this.prisma.transportRequest.findMany({
        where: { providerId: userId },
        include: { requester: { select: { profile: { select: { fullName: true, city: true } } } } },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      this.prisma.transportRequest.count({ where: { providerId: userId, status: { in: ['BOOKED', 'PICKED_UP', 'IN_TRANSIT'] as any } } }),
      this.prisma.transportRequest.count({ where: { providerId: userId, status: 'DELIVERED' as any } }),
    ]);

    return {
      provider,
      stats: { totalRequests: requests.length, pendingRequests: pending, deliveredRequests: delivered },
      recentRequests: requests,
    };
  }

  async updateMyProvider(userId: string, dto: UpdateProviderDto) {
    const existing = await this.prisma.transportProfile.findUnique({ where: { userId } });
    if (!existing) throw new NotFoundException('No transport provider profile found');
    return this.prisma.transportProfile.update({ where: { userId }, data: dto as any });
  }

}
