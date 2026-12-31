import { Controller, Delete, Get, Param, Post, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireApproved } from '../common/guards/approved-user.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PaymentProofService } from './payment-proof.service';

// :kind is transport | lab | warehouse
@Controller('payment-proofs/:kind/:invoiceId')
export class PaymentProofsController {
  constructor(private readonly proofs: PaymentProofService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  list(@Param('kind') kind: string, @Param('invoiceId') id: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) { return this.proofs.list(kind, id, userId, role); }

  @Post()
  @RequireApproved()
  @UseInterceptors(FilesInterceptor('files', 5))
  upload(@Param('kind') kind: string, @Param('invoiceId') id: string, @CurrentUser('id') userId: string, @UploadedFiles() files: any[]) { return this.proofs.upload(kind, id, userId, files); }

  @Get(':proofId/url')
  @UseGuards(JwtAuthGuard)
  url(@Param('kind') kind: string, @Param('invoiceId') id: string, @Param('proofId') proofId: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) { return this.proofs.url(kind, id, proofId, userId, role); }

  @Delete(':proofId')
  @RequireApproved()
  remove(@Param('kind') kind: string, @Param('invoiceId') id: string, @Param('proofId') proofId: string, @CurrentUser('id') userId: string) { return this.proofs.remove(kind, id, proofId, userId); }
}
