import { BadRequestException, Body, Controller, Delete, Get, Headers, Param, ParseUUIDPipe, Post, Put, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApprovedUserGuard } from '../common/guards/approved-user.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { InsuranceConfigService } from './insurance-config.service';
import { Actor, InsuranceCoreService } from './insurance-core.service';
import { InsuranceProductsService } from './insurance-products.service';
import { InsuranceSubjectsService } from './insurance-subjects.service';
import { InsuranceQuotesService } from './insurance-quotes.service';
import { InsurancePoliciesService } from './insurance-policies.service';
import { InsuranceClaimsService } from './insurance-claims.service';
import { InsuranceOverviewService } from './insurance-overview.service';
import {
  AcceptPolicyDto, AssessmentDto, CancelPolicyDto, ClaimDocumentDto, ClaimDto, ComplaintDto, DecideClaimDto, DecideFeeDto, DecidePaymentDto, FeeReferenceDto, InsuranceConfigDto, InsuranceDocumentDto, InsuranceNoteDto, InsuranceProductStatusDto,
  IssuePolicyDto, LinkLoanDto, PlotDto, PremiumPaymentDto, QuoteDto, QuoteRequestDto, SaveInsuranceProductDto, SelectQuoteDto, SettleClaimDto,
} from './insurance.dto';

const cleanKey = (k?: string) => (k && /^[A-Za-z0-9_-]{8,100}$/.test(k) ? k : undefined);
const Id = (name = 'id') => Param(name, new ParseUUIDPipe());
const File = () => UseInterceptors(FileInterceptor('file'));
const APPLICANTS = ['FARMER', 'TRADER', 'MILLER', 'EXPORTER', 'BUYER'];

// ─── ADMINISTRATOR: monitoring, settings and AgriConnect's own fee. There is no route that decides a claim. ───
@Controller('insurance/admin')
@UseGuards(ApprovedUserGuard, RolesGuard)
@Roles('ADMIN')
export class InsuranceAdminController {
  constructor(private overview: InsuranceOverviewService, private policies: InsurancePoliciesService, private claims: InsuranceClaimsService, private config: InsuranceConfigService) {}
  @Get('overview') all() { return this.overview.forAdmin(); }
  @Get('config') async getConfig() { return { enabled: await this.config.enabled(), config: await this.config.get() }; }
  @Put('config') saveConfig(@CurrentUser('id') id: string, @Body() dto: InsuranceConfigDto) { return this.config.save(dto, id); }
  @Get('policies/:id') policy(@Id() id: string) { return this.policies.get(id, 'ADMIN'); }
  @Post('policies/:id/fee') fee(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: DecideFeeDto) { return this.policies.decideFee(uid, id, dto); }
  @Get('claims/:id') claim(@Id() id: string) { return this.claims.getForAdmin(id); }
  @Post('complaints/:id/resolve') resolve(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.claims.resolveComplaint(uid, id, dto.note); }
}

// ─── APPLICANT (ownership is checked in the services) ───────────────────────
@Controller('insurance')
export class InsuranceController {
  constructor(
    private core: InsuranceCoreService, private products: InsuranceProductsService, private subjects: InsuranceSubjectsService, private quotes: InsuranceQuotesService, private policies: InsurancePoliciesService,
    private claims: InsuranceClaimsService, private overview: InsuranceOverviewService,
  ) {}

  // Public: what insurers offer today, and whether the service is open
  @Get('products') listProducts() { return this.products.listPublic(); }

  @Get('my') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS)
  my(@CurrentUser('id') uid: string) { return this.overview.forUser(uid); }
  @Get('subjects/:category') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS)
  options(@CurrentUser('id') uid: string, @Param('category') category: string) {
    if (!['CROP', 'TRANSPORT', 'WAREHOUSE'].includes(category)) throw new BadRequestException('Unknown type of insurance');
    return this.subjects.options(uid, category as any);
  }

  @Get('plots') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) plots(@CurrentUser('id') uid: string) { return this.subjects.plots(uid); }
  @Post('plots') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) addPlot(@CurrentUser('id') uid: string, @Body() dto: PlotDto) { return this.subjects.addPlot(uid, dto); }
  @Put('plots/:id') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) editPlot(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: PlotDto) { return this.subjects.changePlot(uid, id, dto); }
  @Delete('plots/:id') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) removePlot(@CurrentUser('id') uid: string, @Id() id: string) { return this.subjects.changePlot(uid, id, { isActive: false }); }

  @Post('requests') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS)
  request(@CurrentUser('id') uid: string, @Body() dto: QuoteRequestDto, @Headers('idempotency-key') key?: string) { return this.quotes.create(uid, dto, cleanKey(key)); }
  @Get('requests/:id') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) getRequest(@CurrentUser('id') uid: string, @Id() id: string) { return this.quotes.getForUser(uid, id); }
  @Post('requests/:id/documents') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) @File()
  requestDocument(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceDocumentDto, @UploadedFile() file: any) { return this.quotes.addDocument(uid, id, dto, file); }
  @Post('requests/:id/withdraw') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) withdraw(@CurrentUser('id') uid: string, @Id() id: string) { return this.quotes.withdraw(uid, id); }
  @Post('quotes/:id/respond') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) respondQuote(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.quotes.respond(uid, id, dto.note); }
  @Post('quotes/:id/select') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) select(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: SelectQuoteDto) { return this.quotes.select(uid, id, dto); }

  @Get('policies/:id') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) policy(@CurrentUser('id') uid: string, @Id() id: string) { return this.policies.getForUser(uid, id); }
  @Post('policies/:id/respond') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) respondPolicy(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.policies.respond(uid, id, dto.note); }
  @Post('policies/:id/documents') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) @File()
  policyDocument(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceDocumentDto, @UploadedFile() file: any) { return this.policies.addDocument(uid, id, 'APPLICANT', dto, file); }
  // Reports a premium paid to the insurer. It changes nothing until the insurer confirms it.
  @Post('policies/:id/payments') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) @File()
  pay(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: PremiumPaymentDto, @UploadedFile() file: any, @Headers('idempotency-key') key?: string) { return this.policies.reportPayment(uid, id, dto, file, cleanKey(key)); }
  @Post('policies/:id/cancel') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) cancel(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.policies.cancelByUser(uid, id, dto.note); }
  @Post('policies/:id/loan') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER') linkLoan(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: LinkLoanDto) { return this.policies.linkLoan(uid, id, dto.loanApplicationId); }
  @Post('policies/:id/fee') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) fee(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: FeeReferenceDto) { return this.policies.reportFee(uid, id, dto.reference); }
  @Post('policies/:id/complaints') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) complain(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: ComplaintDto) { return this.claims.complain(uid, id, dto); }
  @Post('policies/:id/claims') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS)
  submitClaim(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: ClaimDto, @Headers('idempotency-key') key?: string) { return this.claims.submit(uid, id, dto, cleanKey(key)); }

  @Get('claims/:id') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) claim(@CurrentUser('id') uid: string, @Id() id: string) { return this.claims.getForUser(uid, id); }
  @Post('claims/:id/documents') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) @File()
  claimDocument(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: ClaimDocumentDto, @UploadedFile() file: any) { return this.claims.addDocument(uid, id, dto, file); }
  @Post('claims/:id/respond') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) respondClaim(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.claims.respond(uid, id, dto.note); }
  @Post('claims/:id/withdraw') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) withdrawClaim(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.claims.withdraw(uid, id, dto.note); }
  @Post('claims/:id/received') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS) received(@CurrentUser('id') uid: string, @Id() id: string) { return this.claims.confirmReceived(uid, id); }

  // The applicant, staff of the insurer concerned, or an administrator (recorded)
  @Get('documents/:id/url') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles(...APPLICANTS, 'INSURANCE', 'ADMIN') document(@CurrentUser() u: Actor, @Id() id: string) { return this.core.documentUrl(u, id); }
}

// ─── INSURER (membership and staff role are checked in the services) ────────
@Controller('insurer')
@UseGuards(ApprovedUserGuard, RolesGuard)
@Roles('INSURANCE')
export class InsurerController {
  constructor(private products: InsuranceProductsService, private quotes: InsuranceQuotesService, private policies: InsurancePoliciesService, private claims: InsuranceClaimsService, private overview: InsuranceOverviewService) {}
  @Get('overview') summary(@CurrentUser('id') uid: string) { return this.overview.forInsurer(uid); }

  @Get('products') listProducts(@CurrentUser('id') uid: string) { return this.products.listMine(uid); }
  @Post('products') createProduct(@CurrentUser('id') uid: string, @Body() dto: SaveInsuranceProductDto) { return this.products.create(uid, dto); }
  @Put('products/:id') updateProduct(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: SaveInsuranceProductDto) { return this.products.update(uid, id, dto); }
  @Post('products/:id/status') productStatus(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceProductStatusDto) { return this.products.setStatus(uid, id, dto.status); }

  @Get('quotes') listQuotes(@CurrentUser('id') uid: string) { return this.quotes.listForInsurer(uid); }
  @Get('quotes/:id') getQuote(@CurrentUser('id') uid: string, @Id() id: string) { return this.quotes.getForInsurer(uid, id); }
  @Post('quotes/:id/request-info') quoteInfo(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.quotes.requestInfo(uid, id, dto.note); }
  @Post('quotes/:id/quote') quote(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: QuoteDto) { return this.quotes.quote(uid, id, dto); }
  @Post('quotes/:id/decline') decline(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.quotes.decline(uid, id, dto.note); }

  @Get('policies') listPolicies(@CurrentUser('id') uid: string) { return this.policies.listForInsurer(uid); }
  @Get('policies/:id') getPolicy(@CurrentUser('id') uid: string, @Id() id: string) { return this.policies.getForInsurer(uid, id); }
  @Post('policies/:id/request-info') policyInfo(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.policies.requestInfo(uid, id, dto.note); }
  @Post('policies/:id/accept') accept(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: AcceptPolicyDto) { return this.policies.accept(uid, id, dto); }
  @Post('policies/:id/reject') reject(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.policies.reject(uid, id, dto.note); }
  @Post('policies/:id/payments/:paymentId') payment(@CurrentUser('id') uid: string, @Id() id: string, @Id('paymentId') pid: string, @Body() dto: DecidePaymentDto) { return this.policies.decidePayment(uid, id, pid, dto); }
  @Post('policies/:id/issue') @File() issue(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: IssuePolicyDto, @UploadedFile() file: any) { return this.policies.issue(uid, id, dto, file); }
  @Post('policies/:id/cancel') cancel(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: CancelPolicyDto) { return this.policies.cancelByInsurer(uid, id, dto); }
  @Post('policies/:id/documents') @File() policyDocument(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceDocumentDto, @UploadedFile() file: any) { return this.policies.addDocument(uid, id, 'INSURER', dto, file); }

  @Get('claims') listClaims(@CurrentUser('id') uid: string) { return this.claims.listForInsurer(uid); }
  @Get('claims/:id') getClaim(@CurrentUser('id') uid: string, @Id() id: string) { return this.claims.getForInsurer(uid, id); }
  @Post('claims/:id/review') review(@CurrentUser('id') uid: string, @Id() id: string) { return this.claims.review(uid, id); }
  @Post('claims/:id/request-info') claimInfo(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.claims.requestInfo(uid, id, dto.note); }
  @Post('claims/:id/inspection') inspection(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.claims.startAssessment(uid, id, dto.note); }
  @Post('claims/:id/assessment') @File() assess(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: AssessmentDto, @UploadedFile() file: any) { return this.claims.assess(uid, id, dto, file); }
  @Post('claims/:id/decision') decide(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: DecideClaimDto) { return this.claims.decide(uid, id, dto); }
  @Post('claims/:id/reopen') reopen(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.claims.reopen(uid, id, dto.note); }
  @Post('claims/:id/settle') settle(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: SettleClaimDto) { return this.claims.settle(uid, id, dto); }

  @Get('complaints') complaints(@CurrentUser('id') uid: string) { return this.claims.complaintsForInsurer(uid); }
  @Post('complaints/:id/reply') reply(@CurrentUser('id') uid: string, @Id() id: string, @Body() dto: InsuranceNoteDto) { return this.claims.replyToComplaint(uid, id, dto.note); }
}
