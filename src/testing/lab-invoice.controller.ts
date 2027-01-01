import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApprovedUserGuard, RequireApproved } from '../common/guards/approved-user.guard';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { InvoiceReasonDto, SubmitTransportPaymentDto } from '../transport/transport-invoice.service';
import { IssueLabInvoiceDto, LabInvoiceService } from './lab-invoice.service';

@Controller('lab-invoices')
export class LabInvoicesController {
  constructor(private readonly invoices: LabInvoiceService) {}

  @Get('request/:requestId')
  @UseGuards(JwtAuthGuard)
  forRequest(@Param('requestId') requestId: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) { return this.invoices.forRequest(requestId, userId, role); }

  @Post('request/:requestId')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  issue(@Param('requestId') requestId: string, @CurrentUser('id') userId: string, @Body() dto: IssueLabInvoiceDto) { return this.invoices.issue(userId, requestId, dto); }

  @Get(':id')
  @UseGuards(JwtAuthGuard)
  get(@Param('id') id: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) { return this.invoices.get(id, userId, role); }

  @Post(':id/submit-payment')
  @RequireApproved()
  submit(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: SubmitTransportPaymentDto) { return this.invoices.submitPayment(id, userId, dto); }

  @Post(':id/confirm-payment')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  confirm(@Param('id') id: string, @CurrentUser('id') userId: string) { return this.invoices.confirmPayment(id, userId); }

  @Post(':id/reject-payment')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  reject(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: InvoiceReasonDto) { return this.invoices.rejectPayment(id, userId, dto.reason); }

  @Post(':id/void')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  void(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: InvoiceReasonDto) { return this.invoices.void(id, userId, dto.reason); }

  @Post(':id/replace')
  @UseGuards(ApprovedUserGuard, RolesGuard) @Roles('TESTING_AGENCY')
  replace(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: InvoiceReasonDto) { return this.invoices.replace(id, userId, dto.reason); }
}
