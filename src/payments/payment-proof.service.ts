// Payment receipts on transport, laboratory and warehouse invoices. Same rules as seller invoices
// (offers/payment-evidence.util): the payer attaches, the payee sees them once the payment is submitted,
// staff always; files are private and only ever opened through short-lived signed links.
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { destination, Destination } from '../notifications/destinations';
import { recordAudit } from '../common/utils/audit.util';
import {
  canRemoveEvidence, canUploadEvidence, canViewEvidence, MAX_EVIDENCE_BYTES, MAX_EVIDENCE_FILES_PER_INVOICE,
  MAX_EVIDENCE_FILES_PER_REQUEST, partyOf, safeFileName,
} from '../offers/payment-evidence.util';

type UploadedFile = { filename?: string; originalname?: string; mimetype?: string; size?: number };
type Invoice = { number: string; payerId: string; payeeId: string; status: string; link: Destination };
const COLUMN = { transport: 'transportInvoiceId', lab: 'labInvoiceId', warehouse: 'warehouseInvoiceId' } as const;
type Kind = keyof typeof COLUMN;

@Injectable()
export class PaymentProofService {
  constructor(private prisma: PrismaService, private storage: StorageService, private notifications: NotificationsService) {}

  private async invoice(kind: Kind, id: string): Promise<Invoice | null> {
    if (kind === 'transport') {
      const i = await this.prisma.transportInvoice.findUnique({ where: { id } });
      return i && { number: i.invoiceNumber, payerId: i.requesterId, payeeId: i.providerId, status: i.status, link: destination('/transport-portal', { tab: 'shipments', entityType: 'transport', entityId: i.requestId }) };
    }
    if (kind === 'lab') {
      const i = await this.prisma.labInvoice.findUnique({ where: { id } });
      return i && { number: i.invoiceNumber, payerId: i.requesterId, payeeId: i.labId, status: i.status, link: destination('/testing-portal', { entityType: 'testing', entityId: i.requestId }) };
    }
    const i = await this.prisma.warehouseInvoice.findUnique({ where: { id }, include: { warehouse: { select: { userId: true } } } });
    // Warehouse invoices are only UNPAID or PAID; a reported payment is the timestamp.
    return i && {
      number: i.invoiceNumber, payerId: i.depositorId, payeeId: i.warehouse.userId, link: destination('/warehouse-portal', { tab: 'overview', entityType: 'booking', entityId: i.bookingId }),
      status: i.status === 'PAID' ? 'PAYMENT_CONFIRMED' : i.paymentSubmittedAt ? 'PAYMENT_SUBMITTED' : 'ISSUED',
    };
  }

  // Same answer for an unknown kind, a missing invoice and someone else's, so ids cannot be probed.
  private async load(kindRaw: string, id: string, userId: string, role?: string) {
    const kind = Object.prototype.hasOwnProperty.call(COLUMN, kindRaw) ? (kindRaw as Kind) : null;
    const inv = kind && (await this.invoice(kind, id));
    const party = inv && partyOf({ buyerId: inv.payerId, sellerId: inv.payeeId }, userId, role);
    if (!kind || !inv || !party) throw new NotFoundException('Invoice not found');
    return { kind, inv, party, where: { [COLUMN[kind]]: id } };
  }

  private async proof(where: any, proofId: string) {
    const row = await this.prisma.paymentProof.findFirst({ where: { id: proofId, removedAt: null, ...where } });
    if (!row) throw new NotFoundException('File not found');
    return row;
  }

  async upload(kindRaw: string, id: string, userId: string, files: UploadedFile[] | undefined) {
    const { kind, inv, party, where } = await this.load(kindRaw, id, userId);
    const list = (files ?? []).filter((f) => f?.filename);
    if (!list.length) throw new BadRequestException('Attach a screenshot, receipt or PDF (JPG, PNG or PDF, up to 10 MB).');
    if (list.length > MAX_EVIDENCE_FILES_PER_REQUEST) throw new BadRequestException(`You can attach up to ${MAX_EVIDENCE_FILES_PER_REQUEST} files at a time.`);
    if (list.some((f) => (f.size ?? 0) > MAX_EVIDENCE_BYTES)) throw new BadRequestException('Each file must be 10 MB or smaller.');
    if (party !== 'BUYER') throw new ForbiddenException('Only the person paying the invoice can attach a receipt');
    if (!canUploadEvidence(party, inv.status)) throw new BadRequestException('Receipts can only be attached to an open invoice.');
    const existing = await this.prisma.paymentProof.count({ where: { ...where, removedAt: null } });
    if (existing + list.length > MAX_EVIDENCE_FILES_PER_INVOICE) throw new BadRequestException(`An invoice can hold at most ${MAX_EVIDENCE_FILES_PER_INVOICE} files; remove one first.`);
    const rows = await this.prisma.$transaction(list.map((f) => this.prisma.paymentProof.create({
      data: { ...where, uploadedById: userId, s3Key: f.filename as string, fileName: safeFileName(f.originalname), mimeType: f.mimetype || 'application/octet-stream', sizeBytes: f.size ?? 0 } as any,
    })));
    if (inv.status === 'PAYMENT_SUBMITTED') {
      await this.notifications.notify({ userId: inv.payeeId, type: NotificationType.PAYMENT_RECEIVED, title: `Payment receipt added to ${inv.number}`, body: `${rows.length} file${rows.length > 1 ? 's were' : ' was'} attached. Check before you confirm the payment.`, data: inv.link });
    }
    await recordAudit(this.prisma, userId, 'payment_proof_uploaded', `${kind}_invoice`, id, { files: rows.map((r) => r.fileName) });
    return rows.map((r) => this.shape(r));
  }

  async list(kind: string, id: string, userId: string, role?: string) {
    const { inv, party, where } = await this.load(kind, id, userId, role);
    if (!canViewEvidence(party, inv.status)) return [];
    const rows = await this.prisma.paymentProof.findMany({ where: { ...where, removedAt: null }, orderBy: { createdAt: 'asc' } });
    return rows.map((r) => this.shape(r));
  }

  async url(kind: string, id: string, proofId: string, userId: string, role?: string) {
    const { inv, party, where } = await this.load(kind, id, userId, role);
    if (!canViewEvidence(party, inv.status)) throw new NotFoundException('File not found');
    const row = await this.proof(where, proofId);
    return { url: await this.storage.getPresignedUrl(row.s3Key, 300), fileName: row.fileName, mimeType: row.mimeType };
  }

  async remove(kindRaw: string, id: string, proofId: string, userId: string) {
    const { kind, inv, party, where } = await this.load(kindRaw, id, userId);
    if (!canViewEvidence(party, inv.status)) throw new NotFoundException('File not found');
    const row = await this.proof(where, proofId);
    if (!canRemoveEvidence(party, inv.status, row.uploadedById, userId)) throw new ForbiddenException('A receipt can only be removed by the person who attached it, before the payment is submitted');
    await this.prisma.paymentProof.update({ where: { id: proofId }, data: { removedAt: new Date() } });
    await recordAudit(this.prisma, userId, 'payment_proof_removed', `${kind}_invoice`, id, { proofId, fileName: row.fileName });
    return { removed: true };
  }

  private shape(r: any) { return { id: r.id, fileName: r.fileName, mimeType: r.mimeType, sizeBytes: r.sizeBytes, uploadedAt: r.createdAt }; }
}
