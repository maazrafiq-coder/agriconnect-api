// From application to the end of cover. The insurer accepts the risk, confirms the premium and issues its own policy.
// AgriConnect never receives the premium and never makes up a policy number.
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InsurancePolicy, InsurancePolicyStatus, TransactionType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { StoredFile } from '../common/utils/files.util';
import { DECIDERS, InsuranceCoreService, personSelect, Tx } from './insurance-core.service';
import { InsuranceQuotesService } from './insurance-quotes.service';
import { InsuranceSubjectsService } from './insurance-subjects.service';
import { AcceptPolicyDto, CancelPolicyDto, DecideFeeDto, DecidePaymentDto, InsuranceDocumentDto, IssuePolicyDto, PremiumPaymentDto } from './insurance.dto';
import { coverDays, coverEnd, dateOnly, day, daysBetween, dec, num, pkr, todayPk, words } from './insurance.util';

const BEFORE_PAYMENT: InsurancePolicyStatus[] = ['APPLIED', 'UNDERWRITING', 'PAYMENT_DUE'];
export const PENDING_STATUSES: InsurancePolicyStatus[] = [...BEFORE_PAYMENT, 'PAYMENT_REPORTED', 'AWAITING_POLICY'];
const TOLD_HOW_TO_PAY = ['PAYMENT_DUE', 'PAYMENT_REPORTED'];

@Injectable()
export class InsurancePoliciesService {
  constructor(private prisma: PrismaService, private core: InsuranceCoreService, private quotes: InsuranceQuotesService, private subjects: InsuranceSubjectsService) {}

  // ─── VIEWS ────────────────────────────────────────────────────────────────
  static readonly listInclude = {
    institution: { select: { id: true, name: true, city: true, contactPhone: true, contactEmail: true } }, quote: { select: { request: { select: { id: true, requestNumber: true, subject: true, details: true, declaredValue: true } } } },
    loanApplication: { select: { id: true, applicationNumber: true, institution: { select: { name: true } }, loan: { select: { loanNumber: true, status: true } } } }, _count: { select: { claims: true } },
  } as const;
  static readonly detailInclude = {
    ...InsurancePoliciesService.listInclude, payments: { orderBy: { createdAt: 'desc' as const }, include: { documents: true } }, documents: true, events: { orderBy: { createdAt: 'asc' as const } },
    claims: { orderBy: { createdAt: 'desc' as const }, select: { id: true, claimNumber: true, status: true, incidentDate: true, incidentType: true, estimatedLoss: true, approvedAmount: true, createdAt: true } },
    complaints: { orderBy: { createdAt: 'desc' as const } }, user: personSelect,
  };

  /** `side` decides what is left out: the insurer never sees the processing fee, the applicant sees payment details only when a payment is due. */
  view(p: any, side: 'APPLICANT' | 'INSURER' | 'ADMIN') {
    const { paymentInstructions, platformFeeInstructions, ...terms } = p.terms;
    const today = todayPk();
    return {
      id: p.id, applicationNumber: p.applicationNumber, policyNumber: p.policyNumber, status: p.status, statusNote: p.statusNote, infoRequest: p.infoRequest, category: p.category, insurer: p.institution, commodity: p.commodity, quantityTons: num(p.quantityTons),
      sumInsured: num(p.sumInsured), premium: num(p.premium), tax: num(p.tax), insurerFee: num(p.insurerFee), total: num(p.total), coverFrom: p.coverFrom, coverTo: p.coverTo, daysLeft: p.status === 'ACTIVE' ? daysBetween(today, p.coverTo) : null, coverStarted: p.coverFrom <= today,
      terms, subject: p.quote?.request?.subject, details: p.quote?.request?.details, requestNumber: p.quote?.request?.requestNumber, requestId: p.quote?.request?.id, declaredValue: num(p.quote?.request?.declaredValue),
      paymentDueBy: p.paymentDueBy, paymentVerifiedAt: p.paymentVerifiedAt, issuedAt: p.issuedAt, policyDocumentId: p.policyDocumentId, cancelRequestedAt: p.cancelRequestedAt, cancelRequestNote: p.cancelRequestNote, cancelledAt: p.cancelledAt, cancelEffectiveOn: p.cancelEffectiveOn, createdAt: p.createdAt,
      claimCount: p._count?.claims ?? 0, loan: p.loanApplication && { applicationId: p.loanApplication.id, applicationNumber: p.loanApplication.applicationNumber, bank: p.loanApplication.institution.name, loanNumber: p.loanApplication.loan?.loanNumber ?? null },
      ...((side === 'INSURER' || TOLD_HOW_TO_PAY.includes(p.status)) && { paymentInstructions }),
      ...(side !== 'INSURER' && { platformFee: num(p.platformFee), platformFeeStatus: p.platformFeeStatus, platformFeeReference: p.platformFeeReference, platformFeeNote: p.platformFeeNote, platformFeeInstructions: p.platformFeeStatus === 'DUE' ? platformFeeInstructions : null }),
      ...(p.payments && { payments: p.payments.map((x: any) => ({ id: x.id, paymentNumber: x.paymentNumber, kind: x.kind, amount: num(x.amount), paidOn: x.paidOn, reference: x.reference, status: x.status, statusNote: x.statusNote, createdAt: x.createdAt, documents: this.core.documents(x.documents) })) }),
      ...(p.documents && { documents: this.core.documents(p.documents) }), ...(p.events && { events: this.core.events(side === 'INSURER' ? p.events.filter((e: any) => !e.type.startsWith('PLATFORM_FEE')).map((e: any) => (e.data?.platformFee != null ? { ...e, data: { total: e.data.total } } : e)) : p.events) }),
      ...(p.claims && { claims: p.claims.map((c: any) => ({ ...c, estimatedLoss: num(c.estimatedLoss), approvedAmount: num(c.approvedAmount) })) }),
      ...(p.complaints && { complaints: p.complaints.map(({ id, complaintNumber, claimId, subject, description, status, insurerReply, insurerReplyAt, resolution, resolvedAt, createdAt }: any) => ({ id, complaintNumber, claimId, subject, description, status, insurerReply, insurerReplyAt, resolution, resolvedAt, createdAt })) }),
      ...(side !== 'APPLICANT' && p.user && { applicant: this.core.person(p.user) }),
    };
  }

  async listFor(where: any, side: 'APPLICANT' | 'INSURER' | 'ADMIN') {
    const rows = await this.prisma.insurancePolicy.findMany({ where, orderBy: { createdAt: 'desc' }, take: 500, include: { ...InsurancePoliciesService.listInclude, ...(side !== 'APPLICANT' && { user: personSelect }) } });
    return rows.map((p) => this.view(p, side));
  }
  async get(id: string, side: 'APPLICANT' | 'INSURER' | 'ADMIN') {
    const p = await this.prisma.insurancePolicy.findUnique({ where: { id }, include: InsurancePoliciesService.detailInclude as any });
    if (!p) throw new NotFoundException('Policy not found');
    return this.view(p, side);
  }
  async getForUser(userId: string, id: string) { await this.own(userId, id); return this.get(id, 'APPLICANT'); }
  async getForInsurer(userId: string, id: string) {
    const { p } = await this.forInsurer(userId, id);
    return { ...(await this.get(id, 'INSURER')), records: await this.subjects.records(p) };
  }
  async listForInsurer(userId: string) { const m = await this.core.insurer(userId); return this.listFor({ institutionId: m.institution.id }, 'INSURER'); }

  // ─── ACCESS ───────────────────────────────────────────────────────────────
  async own(userId: string, id: string) {
    const p = await this.prisma.insurancePolicy.findUnique({ where: { id }, include: { institution: { select: { name: true } } } });
    if (!p || p.userId !== userId) throw new NotFoundException('Policy not found');
    return p;
  }
  async forInsurer(userId: string, id: string, opts: { decide?: boolean; business?: boolean } = {}) {
    const m = await this.core.insurer(userId, { business: opts.business, ...(opts.decide && { roles: DECIDERS }) });
    const p = await this.prisma.insurancePolicy.findUnique({ where: { id } });
    if (!p || p.institutionId !== m.institution.id) throw new NotFoundException('Policy not found');
    return { m, p };
  }
  async lock(tx: Tx, id: string, allowed: InsurancePolicyStatus[]): Promise<InsurancePolicy> {
    await tx.$queryRaw`SELECT "id" FROM "insurance_policies" WHERE "id" = ${id} FOR UPDATE`;
    const p = await tx.insurancePolicy.findUniqueOrThrow({ where: { id } });
    if (!allowed.includes(p.status)) throw new ConflictException(`This is now ${words(p.status)}, so this is not possible. Refresh and try again.`);
    return p;
  }
  private name(p: { policyNumber: string | null; applicationNumber: string | null }) { return p.policyNumber ?? p.applicationNumber ?? 'your application'; }
  private tellInsurer(p: InsurancePolicy, title: string, body: string, deciders = false) { return this.core.toInsurer(p.institutionId, 'policies', title, body, 'insurancepolicy', p.id, deciders ? DECIDERS : undefined).then((x) => this.core.send(x)); }
  private tellUser(p: InsurancePolicy, title: string, body: string) { return this.core.send(this.core.toUser(p.userId, title, body, 'insurancepolicy', p.id)); }

  // ─── UNDERWRITING ─────────────────────────────────────────────────────────
  async requestInfo(userId: string, id: string, note: string) {
    const { m } = await this.forInsurer(userId, id, { business: true });
    const p = await this.prisma.$transaction(async (tx) => {
      const x = await this.lock(tx, id, ['APPLIED', 'UNDERWRITING']);
      await tx.insurancePolicy.update({ where: { id }, data: { status: 'UNDERWRITING', infoRequest: note.trim() } });
      await this.core.event(tx, { policyId: id }, 'INFO_REQUESTED', 'INSURER', userId, note);
      return x;
    });
    await this.tellUser(p, 'The insurer needs more information', `${m.institution.name}, ${p.applicationNumber}: ${note.trim().slice(0, 300)}`);
    return this.getForInsurer(userId, id);
  }
  async respond(userId: string, id: string, note: string) {
    const p = await this.own(userId, id);
    await this.prisma.$transaction(async (tx) => {
      const x = await this.lock(tx, id, ['UNDERWRITING']);
      if (!x.infoRequest) throw new BadRequestException('The insurer has not asked for anything.');
      await tx.insurancePolicy.update({ where: { id }, data: { infoRequest: null } });
      await this.core.event(tx, { policyId: id }, 'INFO_PROVIDED', 'APPLICANT', userId, note);
    });
    await this.tellInsurer(p, 'The applicant answered your question', `${p.applicationNumber}: ${note.trim().slice(0, 200)}`);
    return this.getForUser(userId, id);
  }
  async addDocument(userId: string, id: string, side: 'APPLICANT' | 'INSURER', dto: InsuranceDocumentDto, file?: StoredFile) {
    const p = side === 'APPLICANT' ? await this.own(userId, id) : (await this.forInsurer(userId, id)).p;
    if (['REJECTED', 'CANCELLED', 'EXPIRED'].includes(p.status)) throw new BadRequestException('This application is closed.');
    if ((await this.prisma.insuranceDocument.count({ where: { policyId: id } })) >= 40) throw new BadRequestException('No more documents can be added.');
    await this.prisma.$transaction(async (tx) => {
      await this.core.addDocument(tx, { policyId: id }, 'SUPPORTING', dto.label, side, userId, file);
      await this.core.event(tx, { policyId: id }, 'DOCUMENT_ADDED', side, userId, dto.label);
    });
    return side === 'APPLICANT' ? this.getForUser(userId, id) : this.getForInsurer(userId, id);
  }

  async accept(userId: string, id: string, dto: AcceptPolicyDto) {
    const { m } = await this.forInsurer(userId, id, { business: true, decide: true });
    const due = dateOnly(dto.paymentDueBy);
    if (due < todayPk()) throw new BadRequestException('The payment date cannot be in the past.');
    const p = await this.prisma.$transaction(async (tx) => {
      const x = await this.lock(tx, id, ['APPLIED', 'UNDERWRITING']);
      if (due > x.coverTo) throw new BadRequestException('Payment must be due before the cover ends.');
      await this.subjects.assertNotDispatched(tx, x);
      await tx.insurancePolicy.update({ where: { id }, data: { status: 'PAYMENT_DUE', infoRequest: null, statusNote: null, paymentDueBy: due, acceptedById: userId } });
      await this.core.event(tx, { policyId: id }, 'ACCEPTED', 'INSURER', userId, null, { paymentDueBy: day(due) });
      return x;
    });
    await this.tellUser(p, 'Insurance application accepted', `Pay ${pkr(+p.total)} to ${m.institution.name} by ${day(due)}, then enter the payment reference. You are not covered until the insurer issues the policy.`);
    return this.getForInsurer(userId, id);
  }
  async reject(userId: string, id: string, note: string) {
    const { m } = await this.forInsurer(userId, id, { decide: true });
    const p = await this.end(id, ['APPLIED', 'UNDERWRITING'], 'REJECTED', 'INSURER', userId, note);
    await this.tellUser(p, 'Insurance application refused', `${m.institution.name}, ${p.applicationNumber}: ${note.trim().slice(0, 300)}`);
    return this.getForInsurer(userId, id);
  }
  private async end(id: string, from: InsurancePolicyStatus[], to: 'REJECTED' | 'CANCELLED', party: 'APPLICANT' | 'INSURER' | 'SYSTEM', actorId: string | null, note: string) {
    return this.prisma.$transaction(async (tx) => {
      const x = await this.lock(tx, id, from);
      await tx.insurancePolicy.update({ where: { id }, data: { status: to, statusNote: note.trim(), infoRequest: null, ...(to === 'CANCELLED' && { cancelledAt: new Date() }), ...(x.platformFeeStatus === 'PENDING' && { platformFeeStatus: 'NONE' }) } });
      await this.core.event(tx, { policyId: id }, to, party, actorId, note);
      return x;
    });
  }

  // ─── PREMIUM ──────────────────────────────────────────────────────────────
  async reportPayment(userId: string, id: string, dto: PremiumPaymentDto, file?: StoredFile, key?: string) {
    const p = await this.own(userId, id);
    if (key && (await this.prisma.insurancePayment.findUnique({ where: { policyId_clientRequestId: { policyId: id, clientRequestId: key } } }))) return this.getForUser(userId, id);
    const paidOn = dateOnly(dto.paidOn);
    const reference = dto.reference.trim();
    if (paidOn > todayPk()) throw new BadRequestException('The payment date cannot be in the future.');
    if (paidOn < todayPk(p.createdAt)) throw new BadRequestException('The payment date cannot be before you applied.');
    try {
      await this.prisma.$transaction(async (tx) => {
        const x = await this.lock(tx, id, ['PAYMENT_DUE']);
        if (!dec(dto.amount).eq(x.total)) throw new BadRequestException(`The amount to pay is ${pkr(+x.total)}. Cover needs the full amount.`);
        await this.subjects.assertNotDispatched(tx, x);
        const used = await tx.insurancePayment.count({ where: { status: { not: 'REJECTED' }, reference: { equals: reference, mode: 'insensitive' }, policy: { institutionId: x.institutionId } } });
        if (used) throw new ConflictException('This payment reference is already used for another policy with this insurer.');
        const pay = await tx.insurancePayment.create({ data: { policyId: id, kind: 'PREMIUM', amount: x.total, paidOn, reference, reportedById: userId, clientRequestId: key || null } });
        await tx.insurancePayment.update({ where: { id: pay.id }, data: { paymentNumber: formatDocumentNumber('IPY', pay.paymentSeq, pay.createdAt) } });
        if (file) await this.core.addDocument(tx, { paymentId: pay.id }, 'PAYMENT_PROOF', 'Payment proof', 'APPLICANT', userId, file);
        await tx.insurancePolicy.update({ where: { id }, data: { status: 'PAYMENT_REPORTED', statusNote: null } });
        await this.core.event(tx, { policyId: id }, 'PAYMENT_REPORTED', 'APPLICANT', userId, null, { amount: +x.total, reference });
      });
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException('A payment is already being checked for this policy.');
      throw e;
    }
    await this.tellInsurer(p, 'Premium payment to check', `${p.applicationNumber}: ${pkr(+p.total)}, reference ${reference}.`, true);
    return this.getForUser(userId, id);
  }

  /** Only the insurer knows whether the money arrived. */
  async decidePayment(userId: string, id: string, paymentId: string, dto: DecidePaymentDto) {
    const { m } = await this.forInsurer(userId, id, { decide: true });
    const received = dto.outcome === 'RECEIVED';
    if (!received && !((dto.note?.trim().length ?? 0) >= 5)) throw new BadRequestException('Say what is wrong with the payment.');
    const p = await this.prisma.$transaction(async (tx) => {
      const x = await this.lock(tx, id, ['PAYMENT_REPORTED']);
      const r = await tx.insurancePayment.updateMany({ where: { id: paymentId, policyId: id, kind: 'PREMIUM', status: 'REPORTED' }, data: { status: received ? 'VERIFIED' : 'REJECTED', statusNote: dto.note?.trim() || null, decidedAt: new Date(), decidedById: userId } });
      if (!r.count) throw new NotFoundException('Payment not found');
      const retryBy = new Date(+todayPk() + 2 * 86_400_000);
      await tx.insurancePolicy.update({
        where: { id }, data: received ? { status: 'AWAITING_POLICY', paymentVerifiedAt: new Date(), statusNote: null } : { status: 'PAYMENT_DUE', statusNote: dto.note!.trim(), paymentDueBy: x.paymentDueBy && x.paymentDueBy > retryBy ? x.paymentDueBy : retryBy },
      });
      if (received) await tx.transaction.create({ data: { userId: x.userId, type: TransactionType.INSURANCE_PREMIUM, amount: x.total, description: `Insurance premium paid to ${m.institution.name}, ${x.applicationNumber}`, referenceId: id, referenceType: 'insurance_policy' } });
      await this.core.event(tx, { policyId: id }, received ? 'PAYMENT_VERIFIED' : 'PAYMENT_NOT_RECEIVED', 'INSURER', userId, dto.note);
      return x;
    });
    await this.tellUser(p, received ? 'Premium payment confirmed' : 'Premium payment not received', received ? `${m.institution.name} received your payment for ${p.applicationNumber} and will issue the policy.` : `${m.institution.name}, ${p.applicationNumber}: ${dto.note!.trim().slice(0, 300)}`);
    return this.getForInsurer(userId, id);
  }

  // ─── ISSUE ────────────────────────────────────────────────────────────────
  async issue(userId: string, id: string, dto: IssuePolicyDto, file?: StoredFile) {
    const { m } = await this.forInsurer(userId, id, { business: true, decide: true });
    const from = dateOnly(dto.coverFrom), to = dateOnly(dto.coverTo);
    let p: InsurancePolicy;
    try {
      p = await this.prisma.$transaction(async (tx) => {
        const { receiptId, transportRequestId, plotId } = await tx.insurancePolicy.findUniqueOrThrow({ where: { id } });
        const key = { receiptId, transportRequestId, plotId };
        await this.subjects.lock(tx, key); // the same order as when applying: goods first, then the policy
        const x = await this.lock(tx, id, ['AWAITING_POLICY']);
        const agreed = x.terms as any;
        const agreedFrom = new Date(agreed.coverFrom), agreedTo = new Date(agreed.coverTo);
        const paid = await tx.insurancePayment.findFirstOrThrow({ where: { policyId: id, kind: 'PREMIUM', status: 'VERIFIED' } });
        const earliest = paid.paidOn > agreedFrom ? paid.paidOn : agreedFrom;
        if (from < earliest) throw new BadRequestException(`Cover cannot start before ${day(earliest)}: that is the agreed start, or the day the premium was paid if that was later.`);
        if (to < from || to < todayPk()) throw new BadRequestException('Cover must end today or later, and after it starts.');
        if (coverDays(from, to) > coverDays(agreedFrom, agreedTo)) throw new BadRequestException(`The agreed cover is ${coverDays(agreedFrom, agreedTo)} days.`);
        if (to < agreedTo) throw new BadRequestException(`The applicant agreed to cover until ${day(agreedTo)}.`);
        if (transportRequestId) {
          const t = await tx.transportRequest.findUniqueOrThrow({ where: { id: transportRequestId }, select: { pickedUpAt: true, status: true } });
          if (t.status === 'CANCELLED' || (t.pickedUpAt && todayPk(t.pickedUpAt) < from)) throw new BadRequestException('These goods left before the cover would start, or the booking was cancelled. Cancel this application and return the premium.');
        }
        await this.subjects.assertNotCovered(tx, { key, commodity: x.commodity, quantityTons: x.quantityTons, from, to, allows: !!agreed.allowsOtherCover, exceptPolicyId: id });
        const doc = await this.core.addDocument(tx, { policyId: id }, 'POLICY', 'Policy document', 'INSURER', userId, file);
        await tx.insurancePolicy.update({
          where: { id }, data: { status: 'ACTIVE', policyNumber: dto.policyNumber.trim(), policyDocumentId: doc.id, coverFrom: from, coverTo: to, issuedAt: new Date(), issuedById: userId, ...(x.platformFeeStatus === 'PENDING' && { platformFeeStatus: 'DUE' }) },
        });
        await this.core.event(tx, { policyId: id }, 'ISSUED', 'INSURER', userId, null, { policyNumber: dto.policyNumber.trim(), coverFrom: day(from), coverTo: day(to) });
        return x;
      });
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException('This policy number is already used for another policy.');
      throw e;
    }
    const fee = p.platformFeeStatus === 'PENDING' ? ` The AgriConnect processing fee of ${pkr(+p.platformFee)} is now due.` : '';
    await this.tellUser(p, 'Your insurance policy was issued', `${m.institution.name}, policy ${dto.policyNumber.trim()}: covered from ${day(from)} to ${day(to)}.${fee}`);
    return this.getForInsurer(userId, id);
  }

  // ─── CANCELLATION ─────────────────────────────────────────────────────────
  /** Before paying, the applicant simply cancels. After that only the insurer can, because money has to be settled. */
  async cancelByUser(userId: string, id: string, note: string) {
    const p = await this.own(userId, id);
    if (BEFORE_PAYMENT.includes(p.status)) {
      await this.end(id, BEFORE_PAYMENT, 'CANCELLED', 'APPLICANT', userId, note);
      await this.tellInsurer(p, 'Insurance application cancelled', `${p.applicationNumber}: ${note.trim().slice(0, 200)}`);
      return this.getForUser(userId, id);
    }
    await this.prisma.$transaction(async (tx) => {
      const x = await this.lock(tx, id, ['PAYMENT_REPORTED', 'AWAITING_POLICY', 'ACTIVE']);
      if (x.cancelRequestedAt) throw new BadRequestException('You already asked the insurer to cancel this.');
      await tx.insurancePolicy.update({ where: { id }, data: { cancelRequestedAt: new Date(), cancelRequestNote: note.trim() } });
      await this.core.event(tx, { policyId: id }, 'CANCELLATION_REQUESTED', 'APPLICANT', userId, note);
    });
    await this.tellInsurer(p, 'Cancellation requested', `${this.name(p)}: ${note.trim().slice(0, 200)}`, true);
    return this.getForUser(userId, id);
  }

  /** Takes effect today, never earlier, so cover for past incidents is not removed. */
  async cancelByInsurer(userId: string, id: string, dto: CancelPolicyDto) {
    const { m } = await this.forInsurer(userId, id, { decide: true });
    const today = todayPk();
    const refund = dec(dto.refundAmount ?? 0);
    const p = await this.prisma.$transaction(async (tx) => {
      const x = await this.lock(tx, id, [...BEFORE_PAYMENT, 'AWAITING_POLICY', 'ACTIVE']);
      if (x.paymentVerifiedAt) {
        if (x.status === 'AWAITING_POLICY' && !refund.eq(x.total)) throw new BadRequestException(`No policy was issued, so the full ${pkr(+x.total)} must be returned. Record the refund to cancel.`);
        if (refund.gt(x.total)) throw new BadRequestException(`The refund cannot be more than the ${pkr(+x.total)} that was paid.`);
      } else if (!refund.isZero()) throw new BadRequestException('No payment was confirmed, so there is nothing to refund.');
      if (!refund.isZero()) {
        const on = dto.refundedOn ? dateOnly(dto.refundedOn) : null;
        if (!dto.refundReference?.trim() || !on || on > today) throw new BadRequestException('Enter the refund reference and the day it was sent.');
        const pay = await tx.insurancePayment.create({ data: { policyId: id, kind: 'REFUND', amount: refund, paidOn: on, reference: dto.refundReference.trim(), status: 'VERIFIED', reportedById: userId, decidedAt: new Date(), decidedById: userId } });
        await tx.insurancePayment.update({ where: { id: pay.id }, data: { paymentNumber: formatDocumentNumber('IPY', pay.paymentSeq, pay.createdAt) } });
        await tx.transaction.create({ data: { userId: x.userId, type: TransactionType.REFUND, amount: refund, description: `Insurance refund from ${m.institution.name}, ${this.name(x)}`, referenceId: id, referenceType: 'insurance_policy' } });
      }
      await tx.insurancePolicy.update({ where: { id }, data: { status: 'CANCELLED', statusNote: dto.note.trim(), infoRequest: null, cancelledAt: new Date(), ...(x.issuedAt && { cancelEffectiveOn: today }), ...(x.platformFeeStatus === 'PENDING' && { platformFeeStatus: 'NONE' }) } });
      await this.core.event(tx, { policyId: id }, 'CANCELLED', 'INSURER', userId, dto.note, { refund: +refund, refundReference: dto.refundReference?.trim() });
      return x;
    });
    await this.tellUser(p, 'Insurance cancelled', `${m.institution.name} cancelled ${this.name(p)}: ${dto.note.trim().slice(0, 300)}${refund.isZero() ? '' : ` Refund recorded: ${pkr(+refund)}.`}`);
    return this.getForInsurer(userId, id);
  }

  // ─── LINKED LOAN ──────────────────────────────────────────────────────────
  async linkLoan(userId: string, id: string, applicationId: string) {
    const p = await this.own(userId, id);
    const a = await this.quotes.checkLoan(userId, applicationId, p.receiptId);
    await this.prisma.$transaction(async (tx) => {
      const x = await this.lock(tx, id, [...PENDING_STATUSES, 'ACTIVE']);
      if (await tx.loan.count({ where: { insurancePolicyId: id, applicationId: { not: applicationId } } })) throw new BadRequestException('A bank already relies on this policy for another loan.');
      if (x.loanApplicationId === applicationId) return;
      await tx.insurancePolicy.update({ where: { id }, data: { loanApplicationId: applicationId } });
      await this.core.event(tx, { policyId: id }, 'LOAN_LINKED', 'APPLICANT', userId, null, { application: a.applicationNumber, bank: a.institution.name });
    });
    return this.getForUser(userId, id);
  }

  // ─── AGRICONNECT PROCESSING FEE ───────────────────────────────────────────
  // Separate from the premium. Whether it is paid never affects the cover or a claim.
  async reportFee(userId: string, id: string, reference: string) {
    const p = await this.own(userId, id);
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.insurancePolicy.updateMany({ where: { id, platformFeeStatus: 'DUE' }, data: { platformFeeStatus: 'REPORTED', platformFeeReference: reference.trim(), platformFeeNote: null } });
      if (!r.count) throw new BadRequestException('No processing fee is due on this policy.');
      await this.core.event(tx, { policyId: id }, 'PLATFORM_FEE_REPORTED', 'APPLICANT', userId, null, { amount: +p.platformFee, reference: reference.trim() });
    });
    await this.core.send(await this.core.toAdmins('Processing fee to check', `${this.name(p)}: ${pkr(+p.platformFee)}, reference ${reference.trim()}.`, 'insurancepolicy', id));
    return this.getForUser(userId, id);
  }
  async decideFee(adminId: string, id: string, dto: DecideFeeDto) {
    const note = dto.note?.trim() || null;
    if (dto.outcome !== 'PAID' && (!note || note.length < 5)) throw new BadRequestException('Give a reason. The applicant will see it.');
    const p = await this.prisma.insurancePolicy.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Policy not found');
    const to = dto.outcome === 'NOT_RECEIVED' ? 'DUE' : dto.outcome;
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.insurancePolicy.updateMany({ where: { id, platformFeeStatus: { in: dto.outcome === 'WAIVED' ? ['DUE', 'REPORTED'] : ['REPORTED'] } }, data: { platformFeeStatus: to, platformFeeNote: note, platformFeeDecidedAt: new Date(), platformFeeDecidedById: adminId } });
      if (!r.count) throw new BadRequestException(dto.outcome === 'WAIVED' ? 'There is no unpaid fee to waive.' : 'The applicant has not reported paying this fee.');
      if (dto.outcome === 'PAID') await tx.transaction.create({ data: { userId: p.userId, type: TransactionType.PLATFORM_FEE, amount: p.platformFee, description: `AgriConnect processing fee, ${this.name(p)}`, referenceId: id, referenceType: 'insurance_policy' } });
      await this.core.event(tx, { policyId: id }, `PLATFORM_FEE_${dto.outcome}`, 'ADMIN', adminId, note, { amount: +p.platformFee });
      await tx.auditLog.create({ data: { userId: adminId, action: `insurance_fee_${dto.outcome.toLowerCase()}`, entityType: 'insurance_policy', entityId: id, details: { amount: +p.platformFee, reference: p.platformFeeReference, note } } });
    });
    await this.tellUser(p, dto.outcome === 'PAID' ? 'Processing fee received' : dto.outcome === 'WAIVED' ? 'Processing fee waived' : 'Processing fee not received', `${this.name(p)}: ${pkr(+p.platformFee)}.${note ? ` ${note}` : ''}`);
    return this.get(id, 'ADMIN');
  }

  // ─── CLOCK ────────────────────────────────────────────────────────────────
  async expire() {
    const today = todayPk();
    const unpaid = await this.prisma.insurancePolicy.findMany({ where: { status: 'PAYMENT_DUE', paymentDueBy: { lt: today } }, take: 500 });
    for (const p of unpaid) {
      const done = await this.end(p.id, ['PAYMENT_DUE'], 'CANCELLED', 'SYSTEM', null, 'The premium was not paid in time.').catch((e) => { if (e instanceof ConflictException) return null; throw e; });
      if (done) { await this.tellUser(p, 'Insurance application closed', `${p.applicationNumber}: the premium was not paid by ${day(p.paymentDueBy!)}. You are not covered.`); await this.tellInsurer(p, 'Application closed, not paid', p.applicationNumber!); }
    }
    const ended = await this.prisma.insurancePolicy.findMany({ where: { status: 'ACTIVE', coverTo: { lt: today } }, take: 500 });
    for (const p of ended) {
      const moved = await this.prisma.$transaction(async (tx) => {
        const r = await tx.insurancePolicy.updateMany({ where: { id: p.id, status: 'ACTIVE' }, data: { status: 'EXPIRED' } });
        if (r.count) await this.core.event(tx, { policyId: p.id }, 'EXPIRED', 'SYSTEM', null);
        return r.count;
      });
      if (moved) await this.tellUser(p, 'Insurance cover ended', `Policy ${p.policyNumber} ended on ${day(p.coverTo)}. You can still claim for something that happened before then.`);
    }
    return unpaid.length + ended.length;
  }
  /** 30, 7 and 1 days before cover ends. */
  async remind() {
    const today = todayPk();
    const rows = await this.prisma.insurancePolicy.findMany({ where: { status: 'ACTIVE', coverTo: { gte: today, lte: new Date(+today + 30 * 86_400_000) } }, take: 2000 });
    let sent = 0;
    for (const p of rows) {
      const left = daysBetween(today, p.coverTo);
      const step = left <= 1 ? 1 : left <= 7 ? 7 : 30;
      if (step >= coverDays(p.coverFrom, p.coverTo)) continue; // no "30 days left" on a ten-day policy
      sent += await this.core.once(`insurance-expiry:${p.id}:${step}`, () => [this.core.toUser(p.userId, 'Insurance cover ending soon', `Policy ${p.policyNumber} ends on ${day(p.coverTo)}.`, 'insurancepolicy', p.id)]);
    }
    return sent;
  }
  coverEnd(p: InsurancePolicy) { return coverEnd(p); }
}
