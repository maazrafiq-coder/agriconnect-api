// The laboratory's invoice to the requester of a test.
//  * Lines and amount are those of the quotation the requester approved - never client supplied.
//  * Issuable from approval onwards (laboratories may ask for payment in advance), not only after the report.
//  * At most one non-VOID invoice per test (row lock here + partial unique index).
//  * ISSUED -> PAYMENT_SUBMITTED (requester) -> PAYMENT_CONFIRMED (laboratory) | VOID;
//    the laboratory may send a submitted payment back to ISSUED ("not received").
//  * The seller of the product never sees any of this: only requester, laboratory and staff can read it.
import { Injectable, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { NotificationType } from '@prisma/client';
import { IsDateString, IsOptional } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { destination } from '../notifications/destinations';
import { recordAudit } from '../common/utils/audit.util';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { pdfDate, renderPdfDocument } from '../common/pdf/pdf.util';
import { money } from '../transport/transport.shared';
import { SubmitTransportPaymentDto } from '../transport/transport-invoice.service';

export class IssueLabInvoiceDto {
  @IsOptional() @IsDateString() dueDate?: string; // none = payable on receipt
}

const ISSUABLE = ['ASSIGNED', 'SAMPLE_COLLECTED', 'IN_PROGRESS', 'COMPLETED'];
const label = (s: string) => s.toLowerCase().replace(/_/g, ' ');

@Injectable()
export class LabInvoiceService {
  constructor(private prisma: PrismaService, private storage: StorageService, private notifications: NotificationsService) {}

  private toRequester(requestId: string) { return destination('/buyer', { tab: 'testing', entityType: 'testing', entityId: requestId }); }
  private toLab(requestId: string) { return destination('/testing-portal', { entityType: 'testing', entityId: requestId }); }

  // Same answer for "no such invoice" and "not yours", so ids cannot be probed.
  private async load(id: string, userId: string, need: 'LAB' | 'REQUESTER') {
    const inv: any = await this.prisma.labInvoice.findUnique({ where: { id } });
    if (!inv || (inv.labId !== userId && inv.requesterId !== userId)) throw new NotFoundException('Invoice not found');
    if ((need === 'LAB' ? inv.labId : inv.requesterId) !== userId) throw new ForbiddenException(need === 'LAB' ? 'Only the laboratory can do this' : 'Only the requester can do this');
    return inv;
  }

  async issue(labId: string, requestId: string, dto: IssueLabInvoiceDto = {}, replacesId?: string) {
    const dueDate = dto.dueDate ? new Date(dto.dueDate) : null;
    if (dueDate && dueDate.getTime() < Date.now() - 86_400_000) throw new BadRequestException('The due date cannot be in the past');
    const inv: any = await this.prisma.$transaction(async (tx: any) => {
      await tx.$queryRaw`SELECT "id" FROM "testing_requests" WHERE "id" = ${requestId} FOR UPDATE`;
      const r = await tx.testingRequest.findUnique({ where: { id: requestId } });
      if (!r || r.agencyId !== labId) throw new NotFoundException('Request not found');
      if (!ISSUABLE.includes(r.status)) throw new BadRequestException('An invoice can be issued once the requester approves your quotation');
      if (!(Number(r.fee) > 0)) throw new BadRequestException('This test has no agreed fee to invoice');
      const live = await tx.labInvoice.findFirst({ where: { requestId, status: { not: 'VOID' } } });
      if (live) throw new BadRequestException(`This test already has an active invoice (${live.invoiceNumber}). Void it first if it needs to be replaced.`);
      const prev = replacesId ? await tx.labInvoice.findUnique({ where: { id: replacesId } }) : null;

      const q = r.currentQuoteId ? await tx.testingQuote.findUnique({ where: { id: r.currentQuoteId } }) : null;
      let lines: { label: string; amount: number }[] = q
        ? [
          ...(q.lines as any[]).map((l) => ({ label: `Laboratory test: ${l.name}`, amount: Number(l.price) })),
          ...(Number(q.otherCharges) > 0 ? [{ label: q.otherChargesLabel || 'Other charges', amount: Number(q.otherCharges) }] : []),
        ]
        : [];
      // The approved fee is the amount owed. Requests older than quotations (or any mismatch) get one line for it.
      if (Math.abs(lines.reduce((a, l) => a + l.amount, 0) - Number(r.fee)) > 0.001) lines = [{ label: `Laboratory tests: ${(r.servicesRequested ?? []).join(', ')}`, amount: Number(r.fee) }];

      const row = await tx.labInvoice.create({
        data: { invoiceNumber: `TMP-${randomUUID()}`, requestId, labId, requesterId: r.requesterId, lines, amount: r.fee, dueDate, version: prev ? prev.version + 1 : 1, replacesId: replacesId ?? null, issuedAt: new Date() },
      });
      return tx.labInvoice.update({ where: { id: row.id }, data: { invoiceNumber: formatDocumentNumber('LINV', row.invoiceSeq, row.issuedAt) } });
    });
    await this.ensurePdf(inv.id).catch(() => undefined); // best effort; made again on view
    await this.notifications.notify({
      userId: inv.requesterId, type: NotificationType.PAYMENT_DUE, title: `Laboratory invoice ${inv.invoiceNumber} received`,
      body: `The laboratory invoiced ${money(Number(inv.amount))} for your test. ${dueDate ? `Due ${pdfDate(dueDate)}.` : 'Payable on receipt.'}`, data: this.toRequester(requestId),
    });
    await recordAudit(this.prisma, labId, 'lab_invoice_issued', 'testing', requestId, { invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, version: inv.version, replacesId });
    return this.get(inv.id, labId);
  }

  async replace(id: string, labId: string, reason: string) {
    const inv = await this.load(id, labId, 'LAB');
    await this.void(id, labId, reason);
    const due = inv.dueDate && new Date(inv.dueDate).getTime() > Date.now() ? new Date(inv.dueDate).toISOString() : undefined;
    return this.issue(labId, inv.requestId, { dueDate: due }, id);
  }

  async submitPayment(id: string, requesterId: string, dto: SubmitTransportPaymentDto) {
    const inv = await this.load(id, requesterId, 'REQUESTER');
    const res = await this.prisma.labInvoice.updateMany({
      where: { id, status: 'ISSUED' },
      data: { status: 'PAYMENT_SUBMITTED', paymentReference: dto.reference.trim(), paymentNote: dto.note?.trim() || null, paymentSubmittedAt: new Date(), paymentRejectedNote: null },
    });
    if (!res.count) throw new BadRequestException(`Payment can only be submitted on an open invoice (this one is ${label(inv.status)}).`);
    await this.notifications.notify({
      userId: inv.labId, type: NotificationType.PAYMENT_RECEIVED, title: `Payment submitted for ${inv.invoiceNumber}`,
      body: `The requester says they paid (reference ${dto.reference.trim()}). Check your account and confirm the payment.`, data: this.toLab(inv.requestId),
    });
    await recordAudit(this.prisma, requesterId, 'lab_invoice_payment_submitted', 'testing', inv.requestId, { invoiceId: id, reference: dto.reference });
    return this.get(id, requesterId);
  }

  async confirmPayment(id: string, labId: string) {
    const inv = await this.load(id, labId, 'LAB');
    await this.prisma.$transaction(async (tx: any) => {
      const res = await tx.labInvoice.updateMany({ where: { id, status: 'PAYMENT_SUBMITTED' }, data: { status: 'PAYMENT_CONFIRMED', paymentConfirmedAt: new Date(), paymentConfirmedById: labId } });
      if (!res.count) throw new BadRequestException('Only an invoice with a submitted payment can be confirmed.');
      await tx.testingRequest.update({ where: { id: inv.requestId }, data: { paymentStatus: 'PAID' } });
    });
    await this.notifications.notify({ userId: inv.requesterId, type: NotificationType.PAYMENT_RECEIVED, title: `Payment confirmed for ${inv.invoiceNumber}`, body: `The laboratory confirmed your payment of ${money(Number(inv.amount))}.`, data: this.toRequester(inv.requestId) });
    await recordAudit(this.prisma, labId, 'lab_invoice_payment_confirmed', 'testing', inv.requestId, { invoiceId: id });
    return this.get(id, labId);
  }

  async rejectPayment(id: string, labId: string, reason: string) {
    const inv = await this.load(id, labId, 'LAB');
    const res = await this.prisma.labInvoice.updateMany({ where: { id, status: 'PAYMENT_SUBMITTED' }, data: { status: 'ISSUED', paymentRejectedNote: reason.trim(), paymentSubmittedAt: null } });
    if (!res.count) throw new BadRequestException('There is no submitted payment to send back on this invoice.');
    await this.notifications.notify({ userId: inv.requesterId, type: NotificationType.PAYMENT_DUE, title: `Payment not received for ${inv.invoiceNumber}`, body: `The laboratory could not match your payment: ${reason.trim()}. Please check and submit again.`, data: this.toRequester(inv.requestId) });
    await recordAudit(this.prisma, labId, 'lab_invoice_payment_rejected', 'testing', inv.requestId, { invoiceId: id, reason });
    return this.get(id, labId);
  }

  async void(id: string, labId: string, reason: string) {
    const inv = await this.load(id, labId, 'LAB');
    const res = await this.prisma.labInvoice.updateMany({ where: { id, status: { in: ['ISSUED', 'PAYMENT_SUBMITTED'] } }, data: { status: 'VOID', voidedAt: new Date(), voidedById: labId, voidReason: reason.trim() } });
    if (!res.count) throw new BadRequestException(inv.status === 'VOID' ? 'This invoice is already void.' : 'A confirmed invoice cannot be voided.');
    await this.notifications.notify({ userId: inv.requesterId, type: NotificationType.PAYMENT_DUE, title: `Invoice ${inv.invoiceNumber} was voided`, body: `Reason: ${reason.trim()}. A corrected invoice may follow.`, data: this.toRequester(inv.requestId) });
    await recordAudit(this.prisma, labId, 'lab_invoice_voided', 'testing', inv.requestId, { invoiceId: id, reason });
    return this.get(id, labId);
  }

  private async ensurePdf(id: string): Promise<string> {
    const profile = { select: { fullName: true, businessName: true, address: true, city: true } };
    const inv: any = await this.prisma.labInvoice.findUnique({ where: { id }, include: { request: { include: { agency: true, requester: { select: { profile } } } } } });
    if (!inv) throw new NotFoundException('Invoice not found');
    if (inv.s3Key) return inv.s3Key;
    const { agency: a, requester, ...r } = inv.request; const p = requester?.profile;
    const pdf = await renderPdfDocument({
      documentTitle: 'LABORATORY INVOICE', documentNumber: inv.invoiceNumber, issuedAt: inv.issuedAt, dueText: inv.dueDate ? pdfDate(inv.dueDate) : 'On receipt',
      fromLines: [a?.name || 'Laboratory', a?.sampleAddress || '', [a?.city, a?.province].filter(Boolean).join(', ')],
      toLines: [p?.businessName || p?.fullName || 'Requester', p?.address || '', p?.city || ''],
      meta: [
        ['Test request', r.requestNumber],
        ...(r.productSnapshot?.name ? [['Sample', r.productSnapshot.name] as [string, string]] : []),
        ...(inv.version > 1 ? [['Version', `${inv.version} (replaces an earlier invoice)`] as [string, string]] : []),
      ],
      lineItems: inv.lines, totalLabel: 'Total due', totalAmount: Number(inv.amount),
      footerNote: 'Pay the laboratory directly and submit your payment reference on AgriConnect. The laboratory confirms receipt. This is not a receipt of payment.',
    });
    const key = `lab-invoices/${id}.pdf`;
    await this.storage.putObject(key, pdf, 'application/pdf');
    await this.prisma.labInvoice.update({ where: { id }, data: { s3Key: key } });
    return key;
  }

  private shape({ s3Key, ...inv }: any) { return { ...inv, amount: Number(inv.amount) }; }

  async get(id: string, userId: string, role?: string) {
    const inv: any = await this.prisma.labInvoice.findUnique({ where: { id } });
    if (!inv || (inv.labId !== userId && inv.requesterId !== userId && role !== 'ADMIN' && role !== 'MODERATOR')) throw new NotFoundException('Invoice not found');
    let downloadUrl: string | null = null;
    if (inv.status !== 'VOID') {
      try { downloadUrl = await this.storage.getPresignedUrl(inv.s3Key || (await this.ensurePdf(id)), 600); } catch { downloadUrl = null; }
    }
    return { ...this.shape(inv), downloadUrl };
  }

  async forRequest(requestId: string, userId: string, role?: string) {
    const r = await this.prisma.testingRequest.findUnique({ where: { id: requestId }, select: { requesterId: true, agencyId: true } });
    if (!r || (r.requesterId !== userId && r.agencyId !== userId && role !== 'ADMIN' && role !== 'MODERATOR')) throw new NotFoundException('Request not found');
    const rows = await this.prisma.labInvoice.findMany({ where: { requestId }, orderBy: { issuedAt: 'desc' } });
    return rows.map((i) => this.shape(i));
  }
}
