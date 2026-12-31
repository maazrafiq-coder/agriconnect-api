import { Body, Controller, Delete, Get, Headers, MessageEvent, Param, ParseUUIDPipe, Patch, Post, Put, Query, Sse, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Observable } from 'rxjs';
import { ApprovedUserGuard } from '../common/guards/approved-user.guard';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuctionConfigService } from './auction-config.service';
import { LotCertificatesService } from './lot-certificates.service';
import { Actor, AuctionsService } from './auctions.service';
import { AuctionBiddingService } from './auction-bidding.service';
import { AuctionClosingService } from './auction-closing.service';
import { AuctionDepositsService } from './auction-deposits.service';
import { QualityCasesService } from './quality-cases.service';
import { AuctionLiveService } from './auction-live.service';
import {
  AdjustmentDto, AuctionQueryDto, AwardDto, CaseNoteDto, CertificateStatusDto, ConfigDto, DecideCaseDto, DepositOutcomeDto, EvidenceDto, IssueCertificateDto, JoinDto, LotTestDto, OpenCaseDto, PlaceBidDto, ReasonDto, ReportDepositDto,
  RequiredMetricsDto, ReviewAuctionDto, SaveAuctionDto, VerifyDepositDto, VoidAwardDto,
} from './auctions.dto';

const cleanKey = (k?: string) => (k && /^[A-Za-z0-9_-]{8,100}$/.test(k) ? k : undefined);
// Reading needs more room than the site-wide limit: many people behind one mobile network address watch the same auction.
const Watching = () => Throttle({ default: { limit: 600, ttl: 60_000 } });
const Id = (name = 'id') => Param(name, new ParseUUIDPipe());
const TRADERS = ['FARMER', 'TRADER', 'MILLER', 'EXPORTER', 'BUYER', 'INVESTOR'];

// ─── AWARDS AND QUALITY CASES (the buyer and the seller of that award; ownership is checked in the services) ───
@Controller('auctions/awards')
@UseGuards(ApprovedUserGuard, RolesGuard)
@Roles(...TRADERS, 'ADMIN')
export class AuctionAwardsController {
  constructor(private closing: AuctionClosingService, private cases: QualityCasesService) {}
  @Get(':id') get(@CurrentUser() u: Actor, @Id() id: string) { return this.closing.getAward(u, id); }
  @Get(':id/contract') contract(@CurrentUser() u: Actor, @Id() id: string) { return this.closing.contract(u, id); }
  @Post(':id/problem') problem(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: ReasonDto) { return this.closing.reportProblem(u, id, dto.reason); }
  @Get(':id/labs') labs(@CurrentUser() u: Actor, @Id() id: string) { return this.cases.labs(u, id); }
  @Post(':id/inspection') inspect(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: OpenCaseDto) { return this.cases.open(u, id, dto); }
}

@Controller('auctions/cases')
@UseGuards(ApprovedUserGuard, RolesGuard)
@Roles(...TRADERS, 'ADMIN')
export class QualityCasesController {
  constructor(private cases: QualityCasesService) {}
  @Get(':id') get(@CurrentUser() u: Actor, @Id() id: string) { return this.cases.get(u, id); }
  @Post(':id/lab') changeLab(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: OpenCaseDto) { return this.cases.changeLab(u, id, dto); }
  @Post(':id/withdraw') withdraw(@CurrentUser() u: Actor, @Id() id: string) { return this.cases.withdraw(u, id); }
  @Post(':id/respond') respond(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: CaseNoteDto) { return this.cases.respond(u, id, dto.note); }
  @Post(':id/verification') verify(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: OpenCaseDto) { return this.cases.verify(u, id, dto); }
  @Post(':id/adjustment') adjust(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: AdjustmentDto) { return this.cases.adjustment(u, id, dto); }
  @Post(':id/evidence') @UseInterceptors(FileInterceptor('file'))
  evidence(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: EvidenceDto, @UploadedFile() file: any) { return this.cases.addEvidence(u, id, dto.label, file); }
  @Get(':id/evidence/:evidenceId/url') evidenceUrl(@CurrentUser() u: Actor, @Id() id: string, @Id('evidenceId') eid: string) { return this.cases.evidenceUrl(u, id, eid); }
}

// ─── ADMINISTRATOR ──────────────────────────────────────────────────────────
@Controller('auctions/admin')
@UseGuards(ApprovedUserGuard, RolesGuard)
@Roles('ADMIN')
export class AuctionsAdminController {
  constructor(private auctions: AuctionsService, private bidding: AuctionBiddingService, private closing: AuctionClosingService, private cases: QualityCasesService, private config: AuctionConfigService) {}
  @Get() list(@Query('status') status?: string) { return this.auctions.adminList(status); }
  @Get('config') async getConfig() { return { enabled: await this.config.enabled(), config: await this.config.get(), crops: await this.auctions.crops() }; }
  @Put('config') saveConfig(@CurrentUser('id') id: string, @Body() dto: ConfigDto) { return this.config.save(dto, id); }
  @Put('enabled') setEnabled(@CurrentUser('id') id: string, @Body('enabled') enabled: boolean) { return this.config.setEnabled(enabled, id); }
  @Put('crops/:cropId/required-metrics') metrics(@CurrentUser('id') id: string, @Id('cropId') cropId: string, @Body() dto: RequiredMetricsDto) { return this.auctions.setRequiredMetrics(id, cropId, dto.metricIds); }
  @Get('cases') listCases() { return this.cases.adminList(); }
  @Post('cases/:id/decide') decide(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: DecideCaseDto) { return this.cases.decide(u, id, dto); }
  @Get('suspensions') suspensions() { return this.auctions.suspensions(); }
  @Put('suspensions/:userId') suspend(@CurrentUser('id') id: string, @Id('userId') userId: string, @Body() dto: ReasonDto) { return this.auctions.suspend(id, userId, dto.reason); }
  @Delete('suspensions/:userId') unsuspend(@CurrentUser('id') id: string, @Id('userId') userId: string) { return this.auctions.unsuspend(id, userId); }
  @Post('awards/:id/void') voidAward(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: VoidAwardDto) { return this.closing.voidByAdmin(u, id, dto); }
  @Get(':id') get(@Id() id: string) { return this.auctions.adminDetail(id); }
  @Post(':id/review') review(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: ReviewAuctionDto) { return this.auctions.review(uid, id, dto); }
  @Post(':id/cancel') cancel(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: ReasonDto) { return this.auctions.cancel(u, id, dto.reason); }
  @Post(':id/bids/:bidId/void') voidBid(@CurrentUser('id') uid: string, @Id() id: string, @Id('bidId') bidId: string, @Body() dto: ReasonDto) { return this.bidding.voidBid(uid, id, bidId, dto.reason); }
}

// ─── BANK STAFF: DEPOSITS PAID TO THEIR BANK ────────────────────────────────
@Controller('auctions/deposits')
@UseGuards(ApprovedUserGuard, RolesGuard)
export class AuctionDepositsController {
  constructor(private deposits: AuctionDepositsService) {}
  @Get('bank') @Roles('BANK') list(@CurrentUser('id') id: string) { return this.deposits.bankList(id); }
  @Post(':id/verify') @Roles('BANK') verify(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: VerifyDepositDto) { return this.deposits.verify(uid, id, dto); }
  @Post(':id/outcome') @Roles('BANK') outcome(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: DepositOutcomeDto) { return this.deposits.outcome(uid, id, dto); }
  @Get(':id/proof') @Roles(...TRADERS, 'BANK', 'ADMIN') proof(@CurrentUser() u: Actor, @Id() id: string) { return this.deposits.proofUrl(u, id); }
}

// ─── LOT CERTIFICATES ───────────────────────────────────────────────────────
@Controller('lot-certificates')
@UseGuards(ApprovedUserGuard, RolesGuard)
export class LotCertificatesController {
  constructor(private certificates: LotCertificatesService) {}
  @Get('mine') @Roles('FARMER', 'TRADER', 'MILLER', 'EXPORTER') mine(@CurrentUser('id') id: string) { return this.certificates.mine(id); }
  @Get('labs/:cropId') @Roles('FARMER', 'TRADER', 'MILLER', 'EXPORTER') labs(@Id('cropId') cropId: string) { return this.certificates.labsFor(cropId); }
  @Post('tests') @Roles('FARMER', 'TRADER', 'MILLER', 'EXPORTER') request(@CurrentUser('id') id: string, @Body() dto: LotTestDto, @Headers('idempotency-key') key?: string) { return this.certificates.requestTest(id, dto, cleanKey(key)); }
  @Get('lab') @Roles('TESTING_AGENCY') lab(@CurrentUser('id') id: string) { return this.certificates.labView(id); }
  @Post() @Roles('TESTING_AGENCY') issue(@CurrentUser('id') id: string, @Body() dto: IssueCertificateDto) { return this.certificates.issue(id, dto); }
  @Patch(':id/status') @Roles('TESTING_AGENCY', 'ADMIN') status(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: CertificateStatusDto) { return this.certificates.setStatus(u, id, dto); }
  // Any approved user may read a certificate attached to a published auction; everyone else's stays private (checked in the service).
  @Get(':id/document') @Roles(...TRADERS, 'TESTING_AGENCY', 'ADMIN', 'MODERATOR') document(@CurrentUser() u: Actor, @Id() id: string) { return this.certificates.document(u, id); }
}

// ─── EVERYONE ───────────────────────────────────────────────────────────────
@Controller('auctions')
export class AuctionsController {
  constructor(private auctions: AuctionsService, private bidding: AuctionBiddingService, private closing: AuctionClosingService, private deposits: AuctionDepositsService, private live: AuctionLiveService) {}

  @Get() list(@Query() q: AuctionQueryDto) { return this.auctions.list(q); }

  @Get('dashboard') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS)
  dashboard(@CurrentUser('id') id: string) { return this.auctions.dashboard(id); }
  @Get('form-options') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS)
  options(@CurrentUser() u: Actor) { return this.auctions.formOptions(u); }
  @Post() @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS)
  create(@CurrentUser() u: Actor, @Body() dto: SaveAuctionDto, @Headers('idempotency-key') key?: string) { return this.auctions.create(u, dto, cleanKey(key)); }

  // Public: shows bidder numbers, never names or the reserve price.
  @Get(':id') @Watching() @UseGuards(OptionalJwtAuthGuard) detail(@Id() id: string, @CurrentUser() u?: Actor) { return this.auctions.detail(id, u); }
  @Get(':id/bids') @UseGuards(OptionalJwtAuthGuard) bids(@Id() id: string, @CurrentUser() u?: Actor) { return this.auctions.bidHistory(id, u); }
  @Get(':id/live') @Watching() snapshot(@Id() id: string) { return this.auctions.snapshotById(id); }
  @Sse(':id/stream') @Watching()
  async stream(@Id() id: string): Promise<Observable<MessageEvent>> { await this.auctions.snapshotById(id); return this.live.watch(id); }

  @Put(':id') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS)
  update(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: SaveAuctionDto) { return this.auctions.update(u, id, dto); }
  @Post(':id/submit') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS)
  submit(@CurrentUser() u: Actor, @Id() id: string) { return this.auctions.submit(u, id); }
  @Post(':id/cancel') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS)
  cancel(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: ReasonDto) { return this.auctions.cancel(u, id, dto.reason); }

  @Post(':id/join') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS)
  join(@CurrentUser() u: Actor, @Id() id: string, @Body() _dto: JoinDto) { return this.bidding.join(u, id); }
  // More room than the site-wide limit: many people behind one mobile network address may bid at once.
  @Post(':id/bids') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS) @Throttle({ default: { limit: 240, ttl: 60_000 } })
  bid(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: PlaceBidDto, @Headers('idempotency-key') key?: string) { return this.bidding.place(u, id, dto, cleanKey(key)); }

  @Get(':id/offers') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS, 'ADMIN')
  offers(@CurrentUser() u: Actor, @Id() id: string) { return this.auctions.offers(u, id); }
  @Post(':id/award') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS)
  award(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: AwardDto) { return this.closing.decide(u, id, dto); }
  @Post(':id/decline-offers') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS)
  decline(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: ReasonDto) { return this.closing.noAward(id, u, dto.reason.trim()); }

  @Get(':id/deposit') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS)
  depositInfo(@CurrentUser() u: Actor, @Id() id: string) { return this.deposits.instructions(u, id); }
  @Post(':id/deposit') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...TRADERS) @UseInterceptors(FileInterceptor('file'))
  reportDeposit(@CurrentUser() u: Actor, @Id() id: string, @Body() dto: ReportDepositDto, @UploadedFile() file: any) { return this.deposits.report(u, id, dto, file); }
}
