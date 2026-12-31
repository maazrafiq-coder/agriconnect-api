import { Throttle } from '@nestjs/throttler';
import { Controller, Get, Post, Patch, Param, Body, Query, ParseIntPipe, UseGuards, UseInterceptors, UploadedFile } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { TestingService, CreateTestingRequestDto, SubmitReportDto, AgencyQueryDto, RegisterAgencyDto, UpdateAgencyDto } from './testing.service';
import { TransportService, CreateTransportRequestDto, BookTransportDto, TransportQueryDto, RegisterProviderDto, UpdateProviderDto } from './testing.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireApproved } from '../common/guards/approved-user.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles, SELLER_ROLES } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { TestingStatus } from '@prisma/client';
import { ApprovedUserGuard } from '../common/guards/approved-user.guard';
import { TestingFlowService, CreateProductTestDto, SellerAcceptDto, SellerRejectDto } from './testing-flow.service';
import { Headers } from '@nestjs/common';
import { TestingResultsService, SaveResultsDto, ShareResultsDto } from './testing-results.service';
import { TestingReportService, AmendReportFormDto } from './testing-report.service';
import { TestingQuoteService, SendQuoteDto, LabDeclineDto, QuoteResponseDto, QuoteRejectDto } from './testing-quote.service';
import { SampleMethodDto } from './sample-arrangement.util';
import { IDEM } from '../transport/transport.shared';

// ─── TESTING CONTROLLER ───────────────────────────────────────────────────────
@Controller('testing')
export class TestingController {
  constructor(private readonly testingService: TestingService, private readonly flow: TestingFlowService, private readonly quotes: TestingQuoteService, private readonly results: TestingResultsService, private readonly reports: TestingReportService) {}

  @Get('agencies')
  findAgencies(@Query() query: AgencyQueryDto) {
    return this.testingService.findAllAgencies(query);
  }

  // GET /testing/agencies/:userId - public laboratory page
  @Get('agencies/:userId')
  getAgencyProfile(@Param('userId') userId: string) {
    return this.testingService.getAgencyProfile(userId);
  }

  // ─── OPERATOR SELF-SERVICE ───────────────────────────────────────────────
  // POST /testing/register — testing agency operator registers their listing
  @Post('register')
  @RequireApproved()
  register(@CurrentUser('id') userId: string, @Body() dto: RegisterAgencyDto) {
    return this.testingService.registerAgency(userId, dto);
  }

  // GET /testing/my-agency — operator's own listing + request stats
  @Get('my-agency')
  @UseGuards(JwtAuthGuard)
  async getMyAgency(@CurrentUser('id') userId: string) {
    await this.quotes.expireStale({ agencyId: userId });
    return this.testingService.getMyAgency(userId);
  }

  // PATCH /testing/my-agency — edit own listing
  @Patch('my-agency')
  @RequireApproved()
  updateMyAgency(@CurrentUser('id') userId: string, @Body() dto: UpdateAgencyDto) {
    return this.testingService.updateMyAgency(userId, dto);
  }

  @Post('requests')
  @RequireApproved()
  createRequest(@CurrentUser('id') userId: string, @Body() dto: CreateTestingRequestDto, @Headers('idempotency-key') key?: string) {
    if (key && IDEM.test(key)) dto.clientRequestId = key;
    return this.testingService.createRequest(userId, dto);
  }

  // ── Milestone 3: product-linked, seller-confirmed requests ─────────────
  @Get('product-options/:productId')
  @UseGuards(JwtAuthGuard)
  productOptions(@Param('productId') productId: string, @Query('cropId') cropId?: string, @Query('stageId') stageId?: string) {
    return this.flow.options(productId, cropId, stageId);
  }

  @Post('requests/for-product')
  @RequireApproved()
  createForProduct(@CurrentUser('id') userId: string, @Body() dto: CreateProductTestDto, @Headers('idempotency-key') key?: string) {
    if (key && IDEM.test(key)) dto.clientRequestId = key;
    return this.flow.create(userId, dto);
  }

  @Post('requests/:id/cancel')
  @RequireApproved()
  cancelMine(@Param('id') id: string, @CurrentUser('id') userId: string, @Body('comment') comment?: string) {
    return this.quotes.cancel(userId, id, comment);
  }

  // ── Milestone 4A: laboratory quotation + buyer approval ───────────────
  @Get('lab/requests/:id/quote-draft')
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles('TESTING_AGENCY')
  quoteDraft(@Param('id') id: string, @CurrentUser('id') userId: string) { return this.quotes.draft(userId, id); }

  @Post('lab/requests/:id/quote')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  sendQuote(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: SendQuoteDto) { return this.quotes.send(userId, id, dto); }

  @Post('lab/requests/:id/decline')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  labDecline(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: LabDeclineDto) { return this.quotes.decline(userId, id, dto); }

  // The laboratory decides how it collects a sample it arranges: { method: SELF | TRANSPORT }
  @Post('lab/requests/:id/sample-method')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  setSampleMethod(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: SampleMethodDto) { return this.flow.setSampleMethod(userId, id, dto.method); }

  @Post('requests/:id/quote/approve')
  @RequireApproved()
  approveQuote(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: QuoteResponseDto) { return this.quotes.approve(userId, id, dto); }

  @Post('requests/:id/quote/reject')
  @RequireApproved()
  rejectQuote(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: QuoteRejectDto) { return this.quotes.reject(userId, id, dto); }

  // ── Milestone 4B: lab results + buyer opt-in sharing ───────────────────
  @Post('lab/requests/:id/results')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  saveResults(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: SaveResultsDto) { return this.results.save(userId, id, dto); }

  @Post('requests/:id/share')
  @RequireApproved()
  shareResults(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: ShareResultsDto) { return this.results.setShare(userId, id, dto.share); }

  @Get('requests/:id/quotes')
  @UseGuards(JwtAuthGuard)
  listQuotes(@Param('id') id: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) { return this.quotes.list(id, userId, role); }

  @Get('requests/:id/history')
  @UseGuards(JwtAuthGuard)
  history(@Param('id') id: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) {
    return this.flow.history(id, userId, role);
  }

  @Get('seller/requests')
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles(...SELLER_ROLES)
  sellerList(@CurrentUser('id') userId: string) { return this.flow.sellerList(userId); }

  @Get('seller/requests/:id')
  @UseGuards(JwtAuthGuard, RolesGuard) @Roles(...SELLER_ROLES)
  sellerGet(@Param('id') id: string, @CurrentUser('id') userId: string) { return this.flow.sellerGet(userId, id); }

  @Post('seller/requests/:id/accept')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...SELLER_ROLES)
  sellerAccept(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: SellerAcceptDto) { return this.flow.accept(userId, id, dto); }

  @Post('seller/requests/:id/reject')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...SELLER_ROLES)
  sellerReject(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: SellerRejectDto) { return this.flow.reject(userId, id, dto); }

  @Get('requests/my')
  @UseGuards(JwtAuthGuard)
  async getMyRequests(
    @CurrentUser('id') userId: string,
    @Query('role') role: 'requester' | 'agency' = 'requester',
  ) {
    await this.quotes.expireStale(role === 'agency' ? { agencyId: userId } : { requesterId: userId });
    return this.testingService.getMyRequests(userId, role);
  }

  @Patch('requests/:id/status')
  @RequireApproved()
  updateStatus(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Body('status') status: TestingStatus,
    @Body('note') note?: string,
  ) {
    return this.testingService.updateStatus(id, userId, status, note);
  }

  @Post('requests/:id/report')
  @RequireApproved()
  submitReport(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Body() dto: SubmitReportDto,
  ) {
    return this.testingService.submitReport(id, userId, dto);
  }

  // POST /testing/requests/:id/report-file — multipart field "file" (PDF/JPG/PNG, ≤10MB)
  @Post('requests/:id/report-file')
  @RequireApproved()
  @UseInterceptors(FileInterceptor('file'))
  uploadReportFile(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.testingService.uploadReportFile(id, userId, file);
  }

  // GET /testing/requests/:id/reports - every submitted version, newest first (requester, laboratory, staff)
  @Get('requests/:id/reports')
  @UseGuards(JwtAuthGuard)
  listReports(@Param('id') id: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) { return this.reports.list(id, userId, role); }

  @Get('requests/:id/reports/:version/file')
  @UseGuards(JwtAuthGuard)
  reportVersionFile(@Param('id') id: string, @Param('version', ParseIntPipe) version: number, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) { return this.reports.file(id, version, userId, role); }

  // POST /testing/lab/requests/:id/report/corrections - multipart: `data` (JSON) + optional `file`. Adds a version.
  @Post('lab/requests/:id/report/corrections')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  @UseInterceptors(FileInterceptor('file'))
  amendReport(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: AmendReportFormDto, @UploadedFile() file?: Express.Multer.File) { return this.reports.amend(userId, id, dto, file); }

  // GET /testing/requests/:id/report-file — fresh signed link (requester, agency, staff)
  @Get('requests/:id/report-file')
  @UseGuards(JwtAuthGuard)
  getReportFile(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @CurrentUser('role') role: string,
  ) {
    return this.testingService.getReportFile(id, userId, role);
  }

  // GET /testing/admin/all — includes delisted agencies too
  @Get('admin/all')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  adminFindAll() {
    return this.testingService.adminFindAll();
  }

  // PATCH /testing/admin/:id/active — delist/relist without touching the account
  @Patch('admin/:id/active')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  adminSetActive(@Param('id') id: string, @Body('isActive') isActive: boolean, @CurrentUser('id') adminId: string) {
    return this.testingService.adminSetActive(id, isActive, adminId);
  }

  // PATCH /testing/admin/:id/verify — Round 2, Milestone 6
  @Patch('admin/:id/verify')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  adminVerify(@Param('id') id: string, @Body('verified') verified: boolean, @CurrentUser('id') adminId: string) {
    return this.testingService.adminVerify(id, verified, adminId);
  }
}

// ─── TRANSPORT CONTROLLER ─────────────────────────────────────────────────────
@Controller('transport')
export class TransportController {
  constructor(private readonly transportService: TransportService) {}

  @Get('providers')
  findProviders(@Query() query: TransportQueryDto) {
    return this.transportService.findAllProviders(query);
  }

  // GET /transport/providers/:userId - public transporter page
  @Get('providers/:userId')
  getProviderProfile(@Param('userId') userId: string) {
    return this.transportService.getProviderProfile(userId);
  }

  // ─── OPERATOR SELF-SERVICE ───────────────────────────────────────────────
  // POST /transport/register — transport provider operator registers their listing
  @Post('register')
  @RequireApproved()
  register(@CurrentUser('id') userId: string, @Body() dto: RegisterProviderDto) {
    return this.transportService.registerProvider(userId, dto);
  }

  // GET /transport/my-provider — operator's own listing + request stats
  @Get('my-provider')
  @UseGuards(JwtAuthGuard)
  getMyProvider(@CurrentUser('id') userId: string) {
    return this.transportService.getMyProvider(userId);
  }

  // PATCH /transport/my-provider — edit own listing
  @Patch('my-provider')
  @RequireApproved()
  updateMyProvider(@CurrentUser('id') userId: string, @Body() dto: UpdateProviderDto) {
    return this.transportService.updateMyProvider(userId, dto);
  }

  @Post('requests')
  @RequireApproved()
  createRequest(@CurrentUser('id') userId: string, @Body() dto: CreateTransportRequestDto, @Headers('idempotency-key') key?: string) {
    if (key && IDEM.test(key)) dto.clientRequestId = key;
    return this.transportService.createRequest(userId, dto);
  }

  @Post('book')
  @RequireApproved()
  book(@CurrentUser('id') userId: string, @Body() dto: BookTransportDto) {
    return this.transportService.bookTransport(userId, dto);
  }

  // GET /transport/admin/all — includes delisted providers too
  @Get('admin/all')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  adminFindAll() {
    return this.transportService.adminFindAll();
  }

  // PATCH /transport/admin/:id/active — delist/relist without touching the account
  @Patch('admin/:id/active')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  adminSetActive(@Param('id') id: string, @Body('isActive') isActive: boolean, @CurrentUser('id') adminId: string) {
    return this.transportService.adminSetActive(id, isActive, adminId);
  }

  // PATCH /transport/admin/:id/verify — Round 2, Milestone 6
  @Patch('admin/:id/verify')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  adminVerify(@Param('id') id: string, @Body('verified') verified: boolean, @CurrentUser('id') adminId: string) {
    return this.transportService.adminVerify(id, verified, adminId);
  }
}
