import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Put, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApprovedUserGuard } from '../common/guards/approved-user.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { LoanProductsService } from './loan-products.service';
import { LoanApplicationsService } from './loan-applications.service';
import { LoansService } from './loans.service';
import { LoanPledgesService } from './loan-pledges.service';
import {
  AcceptAgreementDto, ApproveApplicationDto, ChargeEntryDto, ConfirmDisbursementDto, DisputeDto, EligibilityDto, EwrDto, LoanInsuranceDto, NoteDto, PartialReleaseDto, PaymentDto, PrepareDisbursementDto, ProductStatusDto, SaveApplicationDto,
  SaveProductDto, SettlementDto, SubmitApplicationDto, UploadLoanDocumentDto, VerifyPaymentDto, WaiverDto, WarehouseAccreditationDto,
} from './loans.dto';

type User = { id: string; role: string };
const cleanKey = (k?: string) => (k && /^[A-Za-z0-9_-]{8,100}$/.test(k) ? k : undefined);

// ─── BORROWER ───────────────────────────────────────────────────────────────
@Controller('loans')
export class LoansController {
  constructor(private products: LoanProductsService, private applications: LoanApplicationsService, private loans: LoansService) {}

  // GET /loans/products - public: what banks offer today
  @Get('products')
  listProducts() { return this.products.listPublic(); }

  @Get('my') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  my(@CurrentUser('id') id: string) { return this.loans.borrowerDashboard(id); }

  @Post('eligibility') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  eligibility(@CurrentUser() user: User, @Body() dto: EligibilityDto) { return this.applications.eligibility(user, dto); }

  @Post('applications') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  create(@CurrentUser() user: User, @Body() dto: SaveApplicationDto, @Headers('idempotency-key') key?: string) { return this.applications.createDraft(user, dto, cleanKey(key)); }

  @Get('applications/:id') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  application(@CurrentUser('id') userId: string, @Param('id') id: string) { return this.applications.getForBorrower(userId, id); }

  @Put('applications/:id') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  update(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: SaveApplicationDto) { return this.applications.updateDraft(user, id, dto); }

  @Post('applications/:id/submit') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  submit(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: SubmitApplicationDto) { return this.applications.submit(user, id, dto); }

  @Post('applications/:id/withdraw') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  withdraw(@CurrentUser('id') userId: string, @Param('id') id: string) { return this.applications.withdraw(userId, id); }

  @Post('applications/:id/respond') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  respond(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: NoteDto) { return this.applications.respond(userId, id, dto.note); }

  @Post('applications/:id/accept') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  accept(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: AcceptAgreementDto) { return this.applications.acceptAgreement(userId, id, dto); }

  @Post('applications/:id/documents') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER') @UseInterceptors(FileInterceptor('file'))
  addDocument(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: UploadLoanDocumentDto, @UploadedFile() file: any) { return this.applications.addBorrowerDocument(userId, id, dto, file); }

  @Delete('applications/:id/documents/:docId') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  removeDocument(@CurrentUser('id') userId: string, @Param('id') id: string, @Param('docId') docId: string) { return this.applications.removeBorrowerDocument(userId, id, docId); }

  // The borrower, or active staff of the bank that received the application
  @Get('applications/:id/documents/:docId/url') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER', 'BANK')
  documentUrl(@CurrentUser() user: User, @Param('id') id: string, @Param('docId') docId: string) { return this.applications.documentUrl(user, id, docId); }

  @Get(':id') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  loan(@CurrentUser('id') userId: string, @Param('id') id: string) { return this.loans.getForBorrower(userId, id); }

  @Post(':id/confirm-receipt') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  confirmReceipt(@CurrentUser('id') userId: string, @Param('id') id: string) { return this.loans.confirmReceipt(userId, id); }

  // Reports a payment made to the bank. It changes nothing until the bank verifies it.
  @Post(':id/payments') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER') @UseInterceptors(FileInterceptor('file'))
  reportPayment(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: PaymentDto, @UploadedFile() file: any, @Headers('idempotency-key') key?: string) { return this.loans.reportPayment(userId, id, dto, file, cleanKey(key)); }

  @Post(':id/disputes') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER')
  dispute(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: DisputeDto) { return this.loans.raiseDispute(user, id, dto); }

  @Get(':id/statement') @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('FARMER', 'TRADER', 'BANK', 'ADMIN')
  statement(@CurrentUser() user: User, @Param('id') id: string) { return this.loans.statementUrl(user, id); }
}

// ─── BANK (membership and staff role are checked in the services) ───────────
@Controller('bank')
@UseGuards(ApprovedUserGuard, RolesGuard)
@Roles('BANK')
export class BankController {
  constructor(private products: LoanProductsService, private applications: LoanApplicationsService, private loans: LoansService, private pledges: LoanPledgesService) {}

  // Commodities that have an AgriConnect reference price, so goods can be valued
  @Get('commodities') commodities() { return this.products.commodities(); }
  @Get('products') listProducts(@CurrentUser('id') u: string) { return this.products.listMine(u); }
  @Post('products') createProduct(@CurrentUser('id') u: string, @Body() dto: SaveProductDto) { return this.products.create(u, dto); }
  @Put('products/:id') updateProduct(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: SaveProductDto) { return this.products.update(u, id, dto); }
  @Patch('products/:id/status') productStatus(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: ProductStatusDto) { return this.products.setStatus(u, id, dto.status); }

  @Get('applications') listApplications(@CurrentUser('id') u: string, @Query('status') status?: string) { return this.applications.listForBank(u, status); }
  @Get('applications/:id') application(@CurrentUser('id') u: string, @Param('id') id: string) { return this.applications.getForBank(u, id); }
  @Get('applications/:id/kyc') kyc(@CurrentUser('id') u: string, @Param('id') id: string) { return this.applications.kyc(u, id); }
  @Get('applications/:id/kyc/:docId/url') kycDocument(@CurrentUser('id') u: string, @Param('id') id: string, @Param('docId') docId: string) { return this.applications.kycDocumentUrl(u, id, docId); }
  @Post('applications/:id/review') review(@CurrentUser('id') u: string, @Param('id') id: string) { return this.applications.startReview(u, id); }
  @Post('applications/:id/request-info') requestInfo(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: NoteDto) { return this.applications.requestInfo(u, id, dto.note); }
  @Post('applications/:id/approve') approve(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: ApproveApplicationDto) { return this.applications.approve(u, id, dto); }
  @Post('applications/:id/reject') reject(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: NoteDto) { return this.applications.reject(u, id, dto.note); }
  @Post('applications/:id/documents') @UseInterceptors(FileInterceptor('file'))
  addDocument(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: UploadLoanDocumentDto, @UploadedFile() file: any) { return this.applications.addBankDocument(u, id, dto, file); }

  @Get('loans') listLoans(@CurrentUser('id') u: string) { return this.loans.listForBank(u); }
  @Get('loans/:id') loan(@CurrentUser('id') u: string, @Param('id') id: string) { return this.loans.getForBank(u, id); }
  @Get('loans/:id/draft-schedule') draft(@CurrentUser('id') u: string, @Param('id') id: string, @Query('date') date?: string) { return this.loans.draft(u, id, date); }
  @Post('loans/:id/disbursement') prepare(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: PrepareDisbursementDto) { return this.loans.prepareDisbursement(u, id, dto); }
  @Post('loans/:id/disbursement/confirm') confirm(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: ConfirmDisbursementDto) { return this.loans.confirmDisbursement(u, id, dto); }
  @Put('loans/:id/insurance') insurance(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: LoanInsuranceDto) { return this.loans.updateInsurance(u, id, dto); }
  @Post('loans/:id/cancel') cancel(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: NoteDto) { return this.loans.cancel(u, id, dto.note); }
  @Post('loans/:id/payments') @UseInterceptors(FileInterceptor('file'))
  recordPayment(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: PaymentDto, @UploadedFile() file: any, @Headers('idempotency-key') key?: string) { return this.loans.recordPayment(u, id, dto, file, cleanKey(key)); }
  @Post('loans/:id/payments/:paymentId/verify') verify(@CurrentUser('id') u: string, @Param('id') id: string, @Param('paymentId') p: string, @Body() dto: VerifyPaymentDto) { return this.loans.verifyPayment(u, id, p, dto); }
  @Post('loans/:id/payments/:paymentId/reject') rejectPayment(@CurrentUser('id') u: string, @Param('id') id: string, @Param('paymentId') p: string, @Body() dto: NoteDto) { return this.loans.rejectPayment(u, id, p, dto.note); }
  @Post('loans/:id/payments/:paymentId/reverse') reversePayment(@CurrentUser('id') u: string, @Param('id') id: string, @Param('paymentId') p: string, @Body() dto: NoteDto) { return this.loans.reversePayment(u, id, p, dto.note); }
  @Post('loans/:id/charges') charge(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: ChargeEntryDto) { return this.loans.addCharge(u, id, dto); }
  @Post('loans/:id/waivers') waive(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: WaiverDto) { return this.loans.waive(u, id, dto); }
  @Post('loans/:id/default') markDefault(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: NoteDto) { return this.loans.setDefault(u, id, true, dto.note); }
  @Post('loans/:id/default/clear') clearDefault(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: NoteDto) { return this.loans.setDefault(u, id, false, dto.note); }
  @Post('loans/:id/partial-release') partialRelease(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: PartialReleaseDto) { return this.pledges.partialRelease(u, id, dto); }
  @Post('loans/:id/settlement') prepareSettlement(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: SettlementDto) { return this.loans.prepareSettlement(u, id, dto); }
  @Post('loans/:id/settlement/confirm') confirmSettlement(@CurrentUser('id') u: string, @Param('id') id: string) { return this.loans.confirmSettlement(u, id); }
  @Post('loans/:id/disputes') dispute(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: DisputeDto) { return this.loans.raiseDispute(user, id, dto); }
}

// ─── WAREHOUSE ──────────────────────────────────────────────────────────────
@Controller('warehouse-pledges')
@UseGuards(ApprovedUserGuard, RolesGuard)
@Roles('WAREHOUSE')
export class WarehousePledgesController {
  constructor(private pledges: LoanPledgesService, private loans: LoansService) {}

  @Get() list(@CurrentUser('id') u: string) { return this.pledges.listForWarehouse(u); }
  @Put('receipts/:receiptId/ewr') ewr(@CurrentUser('id') u: string, @Param('receiptId') id: string, @Body() dto: EwrDto) { return this.pledges.setEwrNumber(u, id, dto.externalEwrNumber); }
  @Post(':id/acknowledge') acknowledge(@CurrentUser('id') u: string, @Param('id') id: string) { return this.pledges.acknowledge(u, id); }
  @Post(':id/releases/:releaseId/acknowledge') release(@CurrentUser('id') u: string, @Param('id') id: string, @Param('releaseId') r: string) { return this.pledges.acknowledgeRelease(u, id, r); }
  @Post(':id/problem') async problem(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: DisputeDto) {
    const p = await this.pledges.pledgeForDispute(u, id);
    await this.loans.openDispute(p.application.loan!, p.application, u, 'WAREHOUSE', dto);
    return { reported: true };
  }
}

// ─── ADMIN (sees everything, changes no commercial terms) ───────────────────
@Controller('loans-admin')
@UseGuards(ApprovedUserGuard, RolesGuard)
@Roles('ADMIN')
export class LoansAdminController {
  constructor(private loans: LoansService, private pledges: LoanPledgesService) {}

  @Get('overview') overview() { return this.loans.adminOverview(); }
  @Get('applications/:id') application(@Param('id') id: string) { return this.loans.adminGet(id); }
  @Post('disputes/:id/resolve') resolve(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: NoteDto) { return this.loans.resolveDispute(u, id, dto.note); }
  @Get('warehouses') warehouses() { return this.pledges.adminWarehouses(); }
  @Put('warehouses/:id/accreditation') accreditation(@CurrentUser('id') u: string, @Param('id') id: string, @Body() dto: WarehouseAccreditationDto) { return this.pledges.setAccreditation(u, id, dto); }
}
