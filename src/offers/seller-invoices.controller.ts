import { Controller, Get, Post, Delete, Param, Body, UseGuards, UseInterceptors, UploadedFiles, BadRequestException } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { InvoiceEvidenceService } from './invoice-evidence.service';
import { SellerInvoiceService, SubmitPaymentDto, ReasonDto, IssueInvoiceDto } from './seller-invoice.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireApproved } from '../common/guards/approved-user.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';

// Seller invoices (Phase 2). Static routes ('my', 'issued', 'order/:orderId')
// are declared BEFORE ':id' so they are never captured as an id.
@Controller('invoices')
export class SellerInvoicesController {
  constructor(private readonly invoices: SellerInvoiceService, private readonly evidence: InvoiceEvidenceService) {}

  @Get('my')
  @UseGuards(JwtAuthGuard)
  mine(@CurrentUser('id') userId: string) {
    return this.invoices.listMine(userId, 'buyer');
  }

  @Get('issued')
  @UseGuards(JwtAuthGuard)
  issuedByMe(@CurrentUser('id') userId: string) {
    return this.invoices.listMine(userId, 'seller');
  }

  @Get('order/:orderId')
  @UseGuards(JwtAuthGuard)
  forOrder(@Param('orderId') orderId: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) {
    return this.invoices.forOrder(orderId, userId, role);
  }

  // GET /invoices/order/:orderId/preview - what the invoice will look like (nothing is stored). Seller only.
  @Get('order/:orderId/preview')
  @RequireApproved()
  preview(@Param('orderId') orderId: string, @CurrentUser('id') userId: string) {
    return this.invoices.preview(userId, orderId);
  }

  // POST /invoices/order/:orderId  { confirm: true, previewToken } - seller issues the invoice after previewing it
  @Post('order/:orderId')
  @RequireApproved()
  issue(@Param('orderId') orderId: string, @CurrentUser('id') userId: string, @Body() dto: IssueInvoiceDto) {
    if (dto?.confirm !== true) throw new BadRequestException('Review the invoice preview and confirm it before issuing.');
    return this.invoices.issue(userId, orderId, { previewToken: dto.previewToken });
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  get(@Param('id') id: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) {
    return this.invoices.get(id, userId, role);
  }

  @Post(':id/submit-payment')
  @RequireApproved()
  submitPayment(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: SubmitPaymentDto) {
    return this.invoices.submitPayment(id, userId, dto);
  }

  // Proof of payment (Milestone 3B). Buyer uploads; buyer, seller (after submission) and admin view via signed links.
  @Post(':id/evidence')
  @RequireApproved()
  @UseInterceptors(FilesInterceptor('files', 5))
  uploadEvidence(@Param('id') id: string, @CurrentUser('id') userId: string, @UploadedFiles() files: any[]) {
    return this.evidence.upload(id, userId, files);
  }

  @Get(':id/evidence')
  @UseGuards(JwtAuthGuard)
  listEvidence(@Param('id') id: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) {
    return this.evidence.list(id, userId, role);
  }

  @Get(':id/evidence/:evidenceId/url')
  @UseGuards(JwtAuthGuard)
  evidenceUrl(@Param('id') id: string, @Param('evidenceId') evidenceId: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) {
    return this.evidence.url(id, evidenceId, userId, role);
  }

  @Delete(':id/evidence/:evidenceId')
  @RequireApproved()
  removeEvidence(@Param('id') id: string, @Param('evidenceId') evidenceId: string, @CurrentUser('id') userId: string) {
    return this.evidence.remove(id, evidenceId, userId);
  }

  @Post(':id/confirm-payment')
  @RequireApproved()
  confirmPayment(@Param('id') id: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) {
    return this.invoices.confirmPayment(id, userId, role);
  }

  @Post(':id/reject-payment')
  @RequireApproved()
  rejectPayment(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: ReasonDto) {
    return this.invoices.rejectPayment(id, userId, dto.reason);
  }

  @Post(':id/void')
  @RequireApproved()
  void(@Param('id') id: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string, @Body() dto: ReasonDto) {
    return this.invoices.void(id, userId, role, dto.reason);
  }

  // POST /invoices/:id/replace - void this invoice and issue a corrected one
  @Post(':id/replace')
  @RequireApproved()
  replace(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: ReasonDto) {
    return this.invoices.replace(id, userId, dto.reason);
  }
}
