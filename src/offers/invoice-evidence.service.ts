import { Injectable, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { destination } from '../notifications/destinations';
import { recordAudit } from '../common/utils/audit.util';
import {
  partyOf, canUploadEvidence, canViewEvidence, canRemoveEvidence, safeFileName,
  MAX_EVIDENCE_FILES_PER_INVOICE, MAX_EVIDENCE_FILES_PER_REQUEST, MAX_EVIDENCE_BYTES,
} from './payment-evidence.util';

type UploadedFile = { filename?: string; originalname?: string; mimetype?: string; size?: number };

@Injectable()
export class InvoiceEvidenceService {
  constructor(private prisma: PrismaService, private storage: StorageService, private notifications: NotificationsService) {}

  private async load(invoiceId: string, userId: string, role?: string) {
    const inv = await this.prisma.sellerInvoice.findUnique({ where: { id: invoiceId } });
    // Same answer for "no such invoice" and "not yours", so ids cannot be probed.
    if (!inv) throw new NotFoundException('Invoice not found');
    const party = partyOf(inv, userId, role);
    if (!party) throw new NotFoundException('Invoice not found');
    return { inv, party };
  }

  async upload(invoiceId: string, userId: string, files: UploadedFile[] | undefined) {
    const list = (files ?? []).filter(f => f?.filename);
    if (list.length === 0) throw new BadRequestException('Attach a screenshot, receipt or PDF (JPG, PNG or PDF, up to 10 MB).');
    if (list.length > MAX_EVIDENCE_FILES_PER_REQUEST) throw new BadRequestException(`You can attach up to ${MAX_EVIDENCE_FILES_PER_REQUEST} files at a time.`);
    if (list.some(f => (f.size ?? 0) > MAX_EVIDENCE_BYTES)) throw new BadRequestException('Each file must be 10 MB or smaller.');
    const { inv, party } = await this.load(invoiceId, userId);
    if (party !== 'BUYER') throw new ForbiddenException('Only the buyer can attach proof of payment');
    if (!canUploadEvidence(party, inv.status)) {
      throw new BadRequestException(`Proof of payment can only be attached to an open invoice (this one is ${inv.status.toLowerCase().replace('_', ' ')}).`);
    }
    const existing = await this.prisma.invoicePaymentEvidence.count({ where: { invoiceId, removedAt: null } });
    if (existing + list.length > MAX_EVIDENCE_FILES_PER_INVOICE) {
      throw new BadRequestException(`An invoice can hold at most ${MAX_EVIDENCE_FILES_PER_INVOICE} files; remove one first.`);
    }
    const rows = [];
    for (const f of list) {
      rows.push(await this.prisma.invoicePaymentEvidence.create({
        data: {
          invoiceId, orderId: inv.orderId, uploadedById: userId, s3Key: f.filename as string,
          fileName: safeFileName(f.originalname), mimeType: f.mimetype || 'application/octet-stream', sizeBytes: f.size ?? 0,
        },
      }));
    }
    // The seller is told only once there is a payment claim to look at.
    if (inv.status === 'PAYMENT_SUBMITTED') {
      await this.notifications.notify({
        userId: inv.sellerId,
        type: 'PAYMENT_RECEIVED' as any, // the same enum value submitPayment uses; a literal keeps this file free of the generated client
        title: `Proof of payment added to ${inv.invoiceNumber}`,
        body: `The buyer attached ${rows.length} file${rows.length > 1 ? 's' : ''} as proof of payment. Check them before confirming.`,
        data: destination('/seller', { tab: 'orders', entityType: 'invoice', entityId: invoiceId }),
      });
    }
    await recordAudit(this.prisma, userId, 'invoice_payment_evidence_uploaded', 'invoice', invoiceId, { count: rows.length, files: rows.map(r => r.fileName) });
    return rows.map(r => this.shape(r));
  }

  async list(invoiceId: string, userId: string, role?: string) {
    const { inv, party } = await this.load(invoiceId, userId, role);
    if (!canViewEvidence(party, inv.status)) return [];
    const rows = await this.prisma.invoicePaymentEvidence.findMany({ where: { invoiceId, removedAt: null }, orderBy: { createdAt: 'asc' } });
    return rows.map(r => this.shape(r));
  }

  // A fresh, short-lived signed link; the file itself is never public.
  async url(invoiceId: string, evidenceId: string, userId: string, role?: string) {
    const { inv, party } = await this.load(invoiceId, userId, role);
    const row = await this.prisma.invoicePaymentEvidence.findUnique({ where: { id: evidenceId } });
    if (!canViewEvidence(party, inv.status) || !row || row.invoiceId !== invoiceId || row.removedAt) throw new NotFoundException('File not found');
    const url = await this.storage.getPresignedUrl(row.s3Key, 300);
    await recordAudit(this.prisma, userId, 'invoice_payment_evidence_viewed', 'invoice', invoiceId, { evidenceId });
    return { url, fileName: row.fileName, mimeType: row.mimeType };
  }

  async remove(invoiceId: string, evidenceId: string, userId: string) {
    const { inv, party } = await this.load(invoiceId, userId);
    const row = await this.prisma.invoicePaymentEvidence.findUnique({ where: { id: evidenceId } });
    if (!row || row.invoiceId !== invoiceId || row.removedAt) throw new NotFoundException('File not found');
    if (!canRemoveEvidence(party, inv.status, row.uploadedById, userId)) {
      throw new ForbiddenException('Proof can only be removed by the buyer who attached it, before the payment is submitted');
    }
    await this.prisma.invoicePaymentEvidence.update({ where: { id: evidenceId }, data: { removedAt: new Date(), removedById: userId } });
    await recordAudit(this.prisma, userId, 'invoice_payment_evidence_removed', 'invoice', invoiceId, { evidenceId, fileName: row.fileName });
    return { removed: true };
  }

  private shape(r: any) {
    return { id: r.id, invoiceId: r.invoiceId, fileName: r.fileName, mimeType: r.mimeType, sizeBytes: r.sizeBytes, uploadedAt: r.createdAt, uploadedById: r.uploadedById };
  }
}
