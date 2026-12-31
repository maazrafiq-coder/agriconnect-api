// From accepted agreement to settlement: disbursement, repayments, charges, defaults and disputes.
//
// AgriConnect never holds or moves the money. The bank pays and is paid outside the platform and records it here.
// Two different bank staff are needed for each disbursement, verified payment and settlement.
// The balance is never stored: it is the sum of loan_ledger_entries, which cannot be edited or deleted.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InstitutionMemberRole, Loan, LoanEntryType, LoanStatus, NotificationType, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { destination } from '../notifications/destinations';
import { InstitutionsService } from '../institutions/institutions.service';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { documentData, StoredFile } from '../common/utils/files.util';
import { pdfDate, renderPdfDocument } from '../common/pdf/pdf.util';
import { ApprovedTerms, LoanApplicationsService, words } from './loan-applications.service';
import { LoanPledgesService } from './loan-pledges.service';
import {
  ChargeEntryDto, ConfirmDisbursementDto, DisputeDto, LoanInsuranceDto, PaymentDto, PrepareDisbursementDto, SettlementDto, VerifyPaymentDto, WaiverDto,
} from './loans.dto';
import { addMonths, allocate, balances, Balances, checkSchedule, checkSplit, dateOnly, daysBetween, dec, Dec, draftSchedule, money, pkr, scheduleState, todayPk } from './loan-math.util';

type Tx = Prisma.TransactionClient;
const OPEN: LoanStatus[] = ['ACTIVE', 'DEFAULTED'];
const DECIDERS: InstitutionMemberRole[] = ['APPROVER', 'MANAGER'];
const n = (v: any) => (v == null ? null : Number(v));
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const COMPONENTS = [['PRINCIPAL', 'principal'], ['MARKUP', 'markup'], ['CHARGES', 'charges']] as const;

@Injectable()
export class LoansService {
  private readonly logger = new Logger(LoansService.name);
  constructor(
    private prisma: PrismaService, private storage: StorageService, private notifications: NotificationsService,
    private institutions: InstitutionsService, private applications: LoanApplicationsService, private pledges: LoanPledgesService,
  ) {}

  // ─── SHARED ───────────────────────────────────────────────────────────────
  private async bankLoan(userId: string, loanId: string, opts: { roles?: InstitutionMemberRole[]; business?: boolean } = {}) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK', ...opts });
    const loan = await this.prisma.loan.findUnique({ where: { id: loanId }, include: { application: true } });
    if (!loan || loan.institutionId !== m.institution.id) throw new NotFoundException('Loan not found');
    return { m, loan, app: loan.application };
  }
  private async borrowerLoan(userId: string, loanId: string) {
    const loan = await this.prisma.loan.findUnique({ where: { id: loanId }, include: { application: true } });
    if (!loan || loan.borrowerId !== userId) throw new NotFoundException('Loan not found');
    return { loan, app: loan.application };
  }
  /** Locks the loan until the transaction ends, so balances cannot move while we decide. */
  private async lock(tx: Tx, loanId: string, allowed: LoanStatus[]): Promise<Loan> {
    await tx.$queryRaw`SELECT "id" FROM "loans" WHERE "id" = ${loanId} FOR UPDATE`;
    const loan = await tx.loan.findUniqueOrThrow({ where: { id: loanId } });
    if (!allowed.includes(loan.status)) throw new ConflictException(`This loan is ${words(loan.status)}, so this is not possible.`);
    return loan;
  }
  private async balance(tx: Tx | PrismaService, loanId: string): Promise<Balances> {
    return balances(await tx.loanLedgerEntry.findMany({ where: { loanId }, select: { component: true, amount: true } }));
  }
  private async post(tx: Tx, loan: Loan, rows: { type: LoanEntryType; component: any; amount: Dec; description: string; reference?: string | null; paymentId?: string; reversesId?: string; effectiveOn: Date }[], userId: string) {
    for (const r of rows) if (!r.amount.isZero()) await tx.loanLedgerEntry.create({ data: { ...r, loanId: loan.id, createdById: userId } });
    // A settlement prepared on the old balance no longer counts.
    if (loan.settlementPreparedAt) await tx.loan.update({ where: { id: loan.id }, data: { settlementPreparedAt: null, settlementPreparedById: null, settlementReference: null } });
  }
  private twoPeople(first: string | null, second: string) {
    if (first === second) throw new ForbiddenException('Someone else at your bank must confirm what you entered.');
  }
  private rows(schedule: any[]) { return schedule.map((r) => ({ number: r.number, dueDate: r.dueDate, principal: dec(r.principal), markup: dec(r.markup), charges: dec(r.charges) })); }

  // ─── DISBURSEMENT ─────────────────────────────────────────────────────────
  /** The schedule we would suggest, before the bank enters anything. */
  async draft(userId: string, loanId: string, date?: string) {
    const { loan, app } = await this.bankLoan(userId, loanId);
    const start = date && !isNaN(+new Date(date)) ? dateOnly(date) : todayPk();
    return this.suggest(loan, app, start).map((r) => ({ ...r, principal: +r.principal, markup: +r.markup, charges: +r.charges }));
  }
  private upfront(t: ApprovedTerms) { return t.otherCharges.reduce((s, c) => s.add(dec(c.amount)), dec(t.processingFee)); }
  private suggest(loan: Loan, app: any, start: Date) {
    const t = app.approvedTerms as ApprovedTerms;
    return draftSchedule(loan.principal, app.approvedTenureMonths, start, { ...t, upfrontCharges: this.upfront(t) });
  }

  async prepareDisbursement(userId: string, loanId: string, dto: PrepareDisbursementDto) {
    const { loan, app } = await this.bankLoan(userId, loanId, { business: true });
    const t = app.approvedTerms as unknown as ApprovedTerms;
    const date = dateOnly(dto.date);
    if (date > todayPk()) throw new BadRequestException('The disbursement date cannot be in the future. Record it after the money has been sent.');
    if (date < todayPk(app.acceptedAt!)) throw new BadRequestException('The disbursement date cannot be before the borrower accepted the agreement.');
    if (!dto.schedule?.length && t.repaymentType === 'CUSTOM') throw new BadRequestException('Enter the repayment schedule for this loan.');
    const schedule = dto.schedule?.length ? checkSchedule(dto.schedule, loan.principal, date) : this.suggest(loan, app, date);
    this.withinTerms(schedule, loan, app, t, date);
    const maturity = schedule[schedule.length - 1].dueDate;
    const cover = await this.cover(app, dto, t.insuranceRequired, date, maturity, 'the last repayment');
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, loanId, ['AWAITING_DISBURSEMENT', 'DISBURSEMENT_PREPARED']);
      const pledge = await tx.loanPledge.findUniqueOrThrow({ where: { applicationId: app.id } });
      if (pledge.status !== 'PLEDGED') throw new BadRequestException('Wait until the warehouse confirms that it holds the goods for you.');
      await tx.loanScheduleItem.deleteMany({ where: { loanId } });
      await tx.loanScheduleItem.createMany({ data: schedule.map((r) => ({ ...r, loanId })) });
      await tx.loan.update({
        where: { id: loanId },
        data: {
          status: 'DISBURSEMENT_PREPARED', disbursementDate: date, disbursementReference: dto.reference.trim(), disbursementMethod: dto.method.trim(), ...cover,
          disbursementPreparedById: userId, disbursementPreparedAt: new Date(), startDate: date, maturityDate: maturity,
        },
      });
      await this.applications.event(tx, app.id, 'DISBURSEMENT_PREPARED', 'BANK', userId, null, { reference: dto.reference.trim() });
    });
    await this.tellApprovers(loan, userId, 'Disbursement waiting for your confirmation', `${loan.loanNumber}: ${pkr(+loan.principal)}`);
    return this.getForBank(userId, loanId);
  }

  /**
   * The cover a loan relies on: a policy bought through eInsurance and linked to this application, or a policy from
   * elsewhere that the bank checked itself. Either way it must run until `until`.
   */
  private async cover(app: { id: string; receiptId: string }, dto: LoanInsuranceDto, required: boolean, from: Date, until: Date, untilName: string) {
    if (dto.insurancePolicyId) {
      const p = await this.prisma.insurancePolicy.findUnique({ where: { id: dto.insurancePolicyId } });
      if (!p || p.loanApplicationId !== app.id || p.receiptId !== app.receiptId) throw new BadRequestException('This insurance policy is not linked to this loan.');
      if (p.status !== 'ACTIVE') throw new BadRequestException(`This insurance policy is ${words(p.status)}. The insurer must issue it first.`);
      const pledge = await this.prisma.loanPledge.findUnique({ where: { applicationId: app.id }, select: { quantityTons: true } });
      if (pledge && p.quantityTons.lt(pledge.quantityTons)) throw new BadRequestException(`This policy covers ${p.quantityTons} tons, but ${pledge.quantityTons} tons are pledged.`);
      if (p.coverFrom > from) throw new BadRequestException(`This policy only starts on ${ymd(p.coverFrom)}.`);
      if (p.coverTo < until) throw new BadRequestException(`This policy ends on ${ymd(p.coverTo)}, before ${untilName} (${ymd(until)}).`);
      return { insurancePolicyId: p.id, insuranceReference: p.policyNumber, insuranceValidUntil: p.coverTo };
    }
    const reference = dto.insuranceReference?.trim();
    if (!reference) {
      if (required) throw new BadRequestException('This loan requires insurance. Choose the linked policy, or enter the policy you checked.');
      return { insurancePolicyId: null, insuranceReference: null, insuranceValidUntil: null };
    }
    if (!dto.insuranceValidUntil) throw new BadRequestException('Enter the date this insurance policy ends.');
    const ends = dateOnly(dto.insuranceValidUntil);
    if (ends < until) throw new BadRequestException(`This policy ends on ${ymd(ends)}, before ${untilName} (${ymd(until)}).`);
    return { insurancePolicyId: null, insuranceReference: reference, insuranceValidUntil: ends };
  }

  /** Renewed or replacement cover on a running loan. The earlier policy stays in the history. */
  async updateInsurance(userId: string, loanId: string, dto: LoanInsuranceDto) {
    const { m, loan, app } = await this.bankLoan(userId, loanId);
    const today = todayPk();
    const cover = await this.cover(app, dto, true, today, today, 'today');
    await this.prisma.$transaction(async (tx) => {
      const l = await this.lock(tx, loanId, OPEN);
      await tx.loan.update({ where: { id: loanId }, data: cover });
      await this.applications.event(tx, app.id, 'INSURANCE_UPDATED', 'BANK', userId, null, { from: l.insuranceReference, to: cover.insuranceReference, validUntil: ymd(cover.insuranceValidUntil!) });
    });
    await this.notifications.notify(this.applications.toBorrower(app, 'Insurance recorded on your loan', `${m.institution.name}, ${loan.loanNumber}: policy ${cover.insuranceReference}, valid until ${ymd(cover.insuranceValidUntil!)}.`));
    return this.getForBank(userId, loanId);
  }

  /** The schedule may not cost the borrower more, or run longer, than the agreement they accepted. */
  private withinTerms(schedule: { dueDate: Date; markup: Dec; charges: Dec }[], loan: Loan, app: any, t: ApprovedTerms, start: Date) {
    const last = schedule[schedule.length - 1].dueDate;
    const latest = addMonths(start, app.approvedTenureMonths);
    if (daysBetween(latest, last) > 7) throw new BadRequestException(`The last repayment is after the agreed ${app.approvedTenureMonths} months.`);
    const charges = schedule.reduce((s, r) => s.add(r.charges), dec(0));
    if (charges.gt(this.upfront(t))) throw new BadRequestException(`The charges add up to ${pkr(charges)}, more than the ${pkr(this.upfront(t))} the borrower agreed to.`);
    const markup = schedule.reduce((s, r) => s.add(r.markup), dec(0));
    // Highest possible figure at the agreed rate: the full principal for the whole period, on a 360-day year.
    const most = money(dec(loan.principal).mul(t.annualRatePct).div(100).mul(daysBetween(start, last)).div(360));
    const suggested = this.suggest(loan, app, start).reduce((s, r) => s.add(r.markup), dec(0));
    if (markup.gt(Prisma.Decimal.max(most, suggested))) throw new BadRequestException(`The markup adds up to ${pkr(markup)}, more than the agreed ${t.annualRatePct}% a year allows (${pkr(most)}).`);
  }

  async confirmDisbursement(userId: string, loanId: string, dto: ConfirmDisbursementDto) {
    const { m, loan, app } = await this.bankLoan(userId, loanId, { roles: DECIDERS, business: true });
    await this.prisma.$transaction(async (tx) => {
      const l = await this.lock(tx, loanId, ['DISBURSEMENT_PREPARED']);
      this.twoPeople(l.disbursementPreparedById, userId);
      if (+new Date(dto.preparedAt) !== +l.disbursementPreparedAt!) throw new ConflictException('The disbursement details changed while you were reading them. Check them again.');
      if (l.insurancePolicyId && (await tx.insurancePolicy.findUniqueOrThrow({ where: { id: l.insurancePolicyId } })).status !== 'ACTIVE') throw new BadRequestException('The insurance policy for this loan is no longer active. Enter the disbursement again with valid insurance.');
      const schedule = this.rows(await tx.loanScheduleItem.findMany({ where: { loanId } }));
      const sum = (k: 'markup' | 'charges') => schedule.reduce((s, r) => s.add(r[k]), dec(0));
      const base = { effectiveOn: l.disbursementDate!, reference: l.disbursementReference };
      await this.post(tx, l, [
        { type: 'DISBURSEMENT', component: 'PRINCIPAL', amount: dec(l.principal), description: 'Loan disbursed', ...base },
        { type: 'SCHEDULED_MARKUP', component: 'MARKUP', amount: sum('markup'), description: (app.approvedTerms as any).structure === 'ISLAMIC' ? 'Profit for the agreed schedule' : 'Markup for the agreed schedule', ...base },
        { type: 'CHARGE', component: 'CHARGES', amount: sum('charges'), description: 'Processing fee and agreed charges', ...base },
      ], userId);
      await tx.loan.update({ where: { id: loanId }, data: { status: 'ACTIVE', disbursementConfirmedAt: new Date(), disbursementConfirmedById: userId } });
      await this.applications.event(tx, app.id, 'DISBURSED', 'BANK', userId, null, { reference: l.disbursementReference, amount: +l.principal });
    });
    await this.notifications.notify(this.applications.toBorrower(app, 'Your loan was disbursed', `${m.institution.name} recorded sending ${pkr(+loan.principal)}. Confirm when you receive it, or raise a dispute if you did not.`));
    return this.getForBank(userId, loanId);
  }

  async confirmReceipt(userId: string, loanId: string) {
    const { loan, app } = await this.borrowerLoan(userId, loanId);
    await this.prisma.$transaction(async (tx) => {
      const l = await this.lock(tx, loanId, OPEN);
      if (l.borrowerConfirmedAt) return;
      await tx.loan.update({ where: { id: loanId }, data: { borrowerConfirmedAt: new Date() } });
      await this.applications.event(tx, app.id, 'FUNDS_RECEIVED', 'BORROWER', userId);
    });
    await this.notifications.notifyMany(await this.applications.toBank(app, 'Borrower confirmed the disbursement', loan.loanNumber, 'loans'));
    return this.getForBorrower(userId, loanId);
  }

  /** Only before the disbursement is confirmed. The goods are freed straight away. */
  async cancel(userId: string, loanId: string, note: string) {
    const { loan, app } = await this.bankLoan(userId, loanId, { roles: DECIDERS });
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, loanId, ['AWAITING_DISBURSEMENT', 'DISBURSEMENT_PREPARED']);
      await this.applications.cancelPledge(tx, app, userId, 'Loan cancelled before disbursement');
      await this.applications.move(tx, app.id, ['ACCEPTED'], { status: 'CANCELLED', closedAt: new Date() });
      await tx.loan.update({ where: { id: loanId }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
      await this.applications.event(tx, app.id, 'LOAN_CANCELLED', 'BANK', userId, note.trim());
    });
    await this.notifications.notifyMany([
      this.applications.toBorrower(app, 'Your loan was cancelled', `${loan.loanNumber}: ${note.trim().slice(0, 300)}. Your goods are no longer on hold.`),
      await this.applications.toWarehouse(app, 'Loan pledge cancelled', 'These goods are no longer on hold for a loan'),
    ]);
    return this.getForBank(userId, loanId);
  }

  // ─── REPAYMENTS ───────────────────────────────────────────────────────────
  private async tellApprovers(loan: Loan, except: string, title: string, body: string) {
    const ids = (await this.institutions.staffIds(loan.institutionId, DECIDERS)).filter((id) => id !== except);
    await this.notifications.notifyMany(ids.map((userId) => ({ userId, type: NotificationType.LOAN_UPDATE, title, body, data: destination('/bank-portal', { tab: 'loans', entityType: 'loan', entityId: loan.applicationId }) })));
  }

  /** Entered by the borrower or by bank staff. Either way it changes nothing until an approver verifies it. */
  private async addPayment(userId: string, loan: Loan, byBank: boolean, dto: PaymentDto, file?: StoredFile, key?: string) {
    const prior = key && (await this.prisma.loanPayment.findUnique({ where: { loanId_clientRequestId: { loanId: loan.id, clientRequestId: key } } }));
    if (prior) return prior;
    const paidOn = dateOnly(dto.paidOn);
    if (paidOn > todayPk()) throw new BadRequestException('The payment date cannot be in the future.');
    if (loan.startDate && paidOn < loan.startDate) throw new BadRequestException('The payment date cannot be before the loan started.');
    const proof = file ? documentData(file) : null;
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, loan.id, OPEN);
        const bal = await this.balance(tx, loan.id);
        if (dec(dto.amount).gt(bal.total)) throw new BadRequestException(`This is more than the outstanding balance (${pkr(bal.total)}).`);
        const row = await tx.loanPayment.create({
          data: { paymentNumber: `TMP-${randomUUID()}`, loanId: loan.id, amount: dto.amount, paidOn, reference: dto.reference.trim(), note: dto.note?.trim() || null, reportedById: userId, reportedByBank: byBank, clientRequestId: key || null },
        });
        if (proof) await tx.loanDocument.create({ data: { ...proof, applicationId: loan.applicationId, paymentId: row.id, kind: 'PAYMENT_PROOF', label: 'Payment proof', uploadedById: userId } });
        await this.applications.event(tx, loan.applicationId, 'PAYMENT_REPORTED', byBank ? 'BANK' : 'BORROWER', userId, null, { amount: dto.amount, reference: dto.reference.trim() });
        return tx.loanPayment.update({ where: { id: row.id }, data: { paymentNumber: formatDocumentNumber('LPY', row.paymentSeq, row.createdAt) } });
      });
    } catch (e: any) {
      if (e?.code !== 'P2002') throw e;
      const same = key && (await this.prisma.loanPayment.findUnique({ where: { loanId_clientRequestId: { loanId: loan.id, clientRequestId: key } } }));
      if (same) return same;
      throw new ConflictException('A payment with this reference is already recorded for this loan.');
    }
  }

  async reportPayment(userId: string, loanId: string, dto: PaymentDto, file?: StoredFile, key?: string) {
    const { loan, app } = await this.borrowerLoan(userId, loanId);
    const p = await this.addPayment(userId, loan, false, dto, file, key);
    await this.notifications.notifyMany(await this.applications.toBank(app, 'Payment to verify', `${loan.loanNumber}: the borrower reported ${pkr(+p.amount)}, reference ${p.reference}.`, 'loans'));
    return this.getForBorrower(userId, loanId);
  }

  async recordPayment(userId: string, loanId: string, dto: PaymentDto, file?: StoredFile, key?: string) {
    const { loan } = await this.bankLoan(userId, loanId);
    const p = await this.addPayment(userId, loan, true, dto, file, key);
    await this.tellApprovers(loan, userId, 'Payment to verify', `${loan.loanNumber}: ${pkr(+p.amount)}, reference ${p.reference}.`);
    return this.getForBank(userId, loanId);
  }

  private async payment(tx: Tx, loanId: string, paymentId: string) {
    const p = await tx.loanPayment.findUnique({ where: { id: paymentId } });
    if (!p || p.loanId !== loanId) throw new NotFoundException('Payment not found');
    return p;
  }

  async verifyPayment(userId: string, loanId: string, paymentId: string, dto: VerifyPaymentDto) {
    const { m, loan, app } = await this.bankLoan(userId, loanId, { roles: DECIDERS });
    const done = await this.prisma.$transaction(async (tx) => {
      const l = await this.lock(tx, loanId, OPEN);
      const p = await this.payment(tx, loanId, paymentId);
      if (p.status !== 'REPORTED') throw new ConflictException(`This payment is already ${words(p.status)}.`);
      this.twoPeople(p.reportedById, userId);
      const bal = await this.balance(tx, loanId);
      const schedule = this.rows(await tx.loanScheduleItem.findMany({ where: { loanId } }));
      const s = dto.split ? checkSplit(dto.split, p.amount, bal) : allocate(p.amount, schedule, bal);
      await tx.loanPayment.update({ where: { id: p.id }, data: { status: 'VERIFIED', verifiedAt: new Date(), verifiedById: userId, principalPart: s.principal, markupPart: s.markup, chargesPart: s.charges } });
      await this.post(tx, l, COMPONENTS.map(([component, k]) => ({ type: 'PAYMENT' as const, component, amount: s[k].neg(), description: `Payment ${p.paymentNumber}`, reference: p.reference, paymentId: p.id, effectiveOn: p.paidOn })), userId);
      await this.applications.event(tx, app.id, 'PAYMENT_VERIFIED', 'BANK', userId, null, { paymentNumber: p.paymentNumber, amount: +p.amount });
      return { p, left: bal.total.sub(p.amount) };
    });
    await this.notifications.notify({ ...this.applications.toBorrower(app, 'Payment confirmed', `${m.institution.name} confirmed ${pkr(+done.p.amount)} on ${loan.loanNumber}. Outstanding: ${pkr(+done.left)}.`), type: NotificationType.PAYMENT_RECEIVED });
    return this.getForBank(userId, loanId);
  }

  async rejectPayment(userId: string, loanId: string, paymentId: string, note: string) {
    const { loan, app } = await this.bankLoan(userId, loanId, { roles: DECIDERS });
    const p = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, loanId, OPEN);
      const row = await this.payment(tx, loanId, paymentId);
      if (row.status !== 'REPORTED') throw new ConflictException(`This payment is already ${words(row.status)}.`);
      await this.applications.event(tx, app.id, 'PAYMENT_REJECTED', 'BANK', userId, note.trim(), { paymentNumber: row.paymentNumber });
      return tx.loanPayment.update({ where: { id: row.id }, data: { status: 'REJECTED', closedReason: note.trim(), closedById: userId, closedAt: new Date() } });
    });
    await this.notifications.notify(this.applications.toBorrower(app, 'Payment not confirmed', `${loan.loanNumber}, reference ${p.reference}: ${note.trim().slice(0, 300)}`));
    return this.getForBank(userId, loanId);
  }

  /** For example a bounced cheque. The original entries stay; opposite entries are added. */
  async reversePayment(userId: string, loanId: string, paymentId: string, note: string) {
    const { loan, app } = await this.bankLoan(userId, loanId, { roles: DECIDERS });
    await this.prisma.$transaction(async (tx) => {
      const l = await this.lock(tx, loanId, OPEN);
      const p = await this.payment(tx, loanId, paymentId);
      if (p.status !== 'VERIFIED') throw new ConflictException('Only a verified payment can be reversed.');
      const entries = await tx.loanLedgerEntry.findMany({ where: { paymentId: p.id, type: 'PAYMENT' } });
      await this.post(tx, l, entries.map((e) => ({ type: 'REVERSAL' as const, component: e.component, amount: dec(e.amount).neg(), description: `Payment ${p.paymentNumber} reversed: ${note.trim()}`, reference: p.reference, paymentId: p.id, reversesId: e.id, effectiveOn: todayPk() })), userId);
      await tx.loanPayment.update({ where: { id: p.id }, data: { status: 'REVERSED', closedReason: note.trim(), closedById: userId, closedAt: new Date() } });
      await this.applications.event(tx, app.id, 'PAYMENT_REVERSED', 'BANK', userId, note.trim(), { paymentNumber: p.paymentNumber });
    });
    await this.notifications.notify(this.applications.toBorrower(app, 'A payment was reversed', `${loan.loanNumber}: ${note.trim().slice(0, 300)}`));
    return this.getForBank(userId, loanId);
  }

  async addCharge(userId: string, loanId: string, dto: ChargeEntryDto) {
    const { loan, app } = await this.bankLoan(userId, loanId, { roles: DECIDERS });
    await this.prisma.$transaction(async (tx) => {
      const l = await this.lock(tx, loanId, OPEN);
      await this.post(tx, l, [{ type: 'CHARGE', component: 'CHARGES', amount: money(dto.amount), description: dto.reason.trim(), effectiveOn: todayPk() }], userId);
      await this.applications.event(tx, app.id, 'CHARGE_ADDED', 'BANK', userId, dto.reason.trim(), { amount: dto.amount });
    });
    await this.notifications.notify(this.applications.toBorrower(app, 'A charge was added to your loan', `${loan.loanNumber}: ${pkr(dto.amount)}. ${dto.reason.trim().slice(0, 300)}`));
    return this.getForBank(userId, loanId);
  }

  async waive(userId: string, loanId: string, dto: WaiverDto) {
    const { loan, app } = await this.bankLoan(userId, loanId, { roles: DECIDERS });
    await this.prisma.$transaction(async (tx) => {
      const l = await this.lock(tx, loanId, OPEN);
      const bal = await this.balance(tx, loanId);
      const owed = bal[dto.component.toLowerCase() as 'principal' | 'markup' | 'charges'];
      if (dec(dto.amount).gt(owed)) throw new BadRequestException(`Only ${pkr(owed)} is outstanding on ${words(dto.component)}.`);
      await this.post(tx, l, [{ type: 'WAIVER', component: dto.component, amount: money(dto.amount).neg(), description: dto.reason.trim(), effectiveOn: todayPk() }], userId);
      await this.applications.event(tx, app.id, 'AMOUNT_WAIVED', 'BANK', userId, dto.reason.trim(), { amount: dto.amount, component: dto.component });
    });
    await this.notifications.notify(this.applications.toBorrower(app, 'The bank reduced your balance', `${loan.loanNumber}: ${pkr(dto.amount)} waived.`));
    return this.getForBank(userId, loanId);
  }

  async setDefault(userId: string, loanId: string, inDefault: boolean, note: string) {
    const { loan, app } = await this.bankLoan(userId, loanId, { roles: DECIDERS });
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, loanId, [inDefault ? 'ACTIVE' : 'DEFAULTED']);
      if (inDefault) {
        const state = scheduleState(this.rows(await tx.loanScheduleItem.findMany({ where: { loanId } })), await this.balance(tx, loanId));
        if (!state.some((r) => r.remaining.gt(0) && r.dueDate < todayPk())) throw new BadRequestException('Nothing is overdue on this loan.');
      }
      await tx.loan.update({ where: { id: loanId }, data: { status: inDefault ? 'DEFAULTED' : 'ACTIVE', defaultedAt: inDefault ? new Date() : null, defaultReason: inDefault ? note.trim() : null } });
      await this.applications.event(tx, app.id, inDefault ? 'MARKED_DEFAULT' : 'DEFAULT_CLEARED', 'BANK', userId, note.trim());
    });
    await this.notifications.notify(this.applications.toBorrower(app, inDefault ? 'Your loan is in default' : 'Your loan is no longer in default', `${loan.loanNumber}: ${note.trim().slice(0, 300)}`));
    return this.getForBank(userId, loanId);
  }

  // ─── SETTLEMENT ───────────────────────────────────────────────────────────
  private async settleable(tx: Tx, loanId: string) {
    const bal = await this.balance(tx, loanId);
    if (!bal.principal.isZero() || !bal.markup.isZero() || !bal.charges.isZero()) {
      throw new BadRequestException(`${pkr(bal.total)} is still outstanding (principal ${pkr(bal.principal)}, markup ${pkr(bal.markup)}, charges ${pkr(bal.charges)}).`);
    }
    if (await tx.loanPayment.count({ where: { loanId, status: 'REPORTED' } })) throw new BadRequestException('Verify or reject the waiting payments first.');
  }

  async prepareSettlement(userId: string, loanId: string, dto: SettlementDto) {
    const { loan, app } = await this.bankLoan(userId, loanId);
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, loanId, OPEN);
      await this.settleable(tx, loanId);
      await tx.loan.update({ where: { id: loanId }, data: { settlementPreparedAt: new Date(), settlementPreparedById: userId, settlementReference: dto.reference.trim() } });
      await this.applications.event(tx, app.id, 'SETTLEMENT_PREPARED', 'BANK', userId, null, { reference: dto.reference.trim() });
    });
    await this.tellApprovers(loan, userId, 'Settlement waiting for your confirmation', loan.loanNumber);
    return this.getForBank(userId, loanId);
  }

  async confirmSettlement(userId: string, loanId: string) {
    const { m, loan, app } = await this.bankLoan(userId, loanId, { roles: DECIDERS });
    await this.prisma.$transaction(async (tx) => {
      const l = await this.lock(tx, loanId, OPEN);
      if (!l.settlementPreparedAt) throw new BadRequestException('Someone at your bank must prepare the settlement first.');
      this.twoPeople(l.settlementPreparedById, userId);
      await this.settleable(tx, loanId);
      await tx.loan.update({ where: { id: loanId }, data: { status: 'SETTLED', settledAt: new Date(), settlementConfirmedById: userId } });
      await this.pledges.instructFinal(tx, app.id, userId);
      await this.applications.event(tx, app.id, 'SETTLED', 'BANK', userId, null, { reference: l.settlementReference });
    });
    await this.statement(loanId).catch((e) => this.logger.error(`Settlement statement for ${loan.loanNumber} was not created yet: ${e?.message}`));
    await this.notifications.notifyMany([
      this.applications.toBorrower(app, 'Your loan is fully settled', `${m.institution.name} confirmed settlement of ${loan.loanNumber}. The warehouse was told to release your goods.`),
      await this.applications.toWarehouse(app, 'Release goods held for a loan', 'The loan is settled. Confirm the release'),
    ]);
    return this.getForBank(userId, loanId);
  }

  /** Written once and kept. Created again only if an earlier attempt failed. */
  private async statement(loanId: string): Promise<string> {
    const l = await this.prisma.loan.findUniqueOrThrow({
      where: { id: loanId }, include: { entries: true, institution: true, application: { include: { receipt: true, pledge: true } }, borrower: { select: { profile: { select: { fullName: true, businessName: true, city: true } } } } },
    });
    if (l.settlementS3Key) return l.settlementS3Key;
    if (l.status !== 'SETTLED') throw new BadRequestException('The statement is available once the loan is settled.');
    const sum = (f: (e: any) => boolean) => Number(l.entries.filter(f).reduce((s, e) => s.add(e.amount), dec(0)));
    const paid = (c: string) => -sum((e) => e.component === c && ['PAYMENT', 'REVERSAL'].includes(e.type));
    const waived = -sum((e) => e.type === 'WAIVER');
    const islamic = (l.application.approvedTerms as any)?.structure === 'ISLAMIC';
    const pdf = await renderPdfDocument({
      documentTitle: 'FINAL SETTLEMENT STATEMENT', statement: true, documentNumber: l.loanNumber, issuedAt: l.settledAt!,
      fromLines: [l.institution.name, l.institution.address, l.institution.city], toLabel: 'Borrower', toLines: [l.borrower.profile?.businessName || l.borrower.profile?.fullName || 'Borrower', l.borrower.profile?.city || ''],
      meta: [
        ['Application', l.application.applicationNumber], ['Disbursed', `${pdfDate(l.disbursementDate!)}, reference ${l.disbursementReference}`], ['Settled', `${pdfDate(l.settledAt!)}, reference ${l.settlementReference}`],
        ['Warehouse receipt', `${l.application.receipt.receiptNumber} (${l.application.receipt.commodity})`], ['Outstanding balance', 'Nil'],
      ],
      lineItems: [
        { label: 'Principal repaid', amount: paid('PRINCIPAL') }, { label: islamic ? 'Profit paid' : 'Markup paid', amount: paid('MARKUP') }, { label: 'Fees and charges paid', amount: paid('CHARGES') },
        ...(waived ? [{ label: `Waived by the bank: PKR ${waived.toLocaleString('en-US')} (not paid)` }] : []),
      ],
      totalLabel: 'Total paid', totalAmount: paid('PRINCIPAL') + paid('MARKUP') + paid('CHARGES'),
      footerNote: 'Recorded and confirmed by the bank named above. AgriConnect did not collect or hold any of this money.',
    });
    const key = `loan-documents/settlement-${l.id}.pdf`;
    await this.storage.putObject(key, pdf, 'application/pdf');
    await this.prisma.loan.update({ where: { id: loanId }, data: { settlementS3Key: key } });
    return key;
  }

  async statementUrl(user: { id: string; role: string }, loanId: string) {
    const loan = await this.prisma.loan.findUnique({ where: { id: loanId } });
    if (!loan) throw new NotFoundException('Loan not found');
    if (loan.borrowerId !== user.id && user.role !== 'ADMIN') {
      if (user.role !== 'BANK') throw new NotFoundException('Loan not found');
      await this.bankLoan(user.id, loanId);
    }
    return { url: await this.storage.getPresignedUrl(await this.statement(loanId), 300), fileName: `Settlement ${loan.loanNumber}.pdf` };
  }

  // ─── DISPUTES ─────────────────────────────────────────────────────────────
  async raiseDispute(user: { id: string; role: string }, loanId: string, dto: DisputeDto) {
    const { loan, app } = user.role === 'BANK' ? await this.bankLoan(user.id, loanId) : await this.borrowerLoan(user.id, loanId);
    await this.openDispute(loan, app, user.id, user.role === 'BANK' ? 'BANK' : 'BORROWER', dto);
    if (user.role === 'BANK') { await this.notifications.notify(this.applications.toBorrower(app, 'A dispute was raised on your loan', dto.subject.trim())); return this.getForBank(user.id, loanId); }
    await this.notifications.notifyMany(await this.applications.toBank(app, 'The borrower raised a dispute', `${loan.loanNumber}: ${dto.subject.trim()}`, 'loans'));
    return this.getForBorrower(user.id, loanId);
  }

  async openDispute(loan: { id: string; loanNumber: string }, app: { id: string }, userId: string, party: 'BANK' | 'BORROWER' | 'WAREHOUSE', dto: DisputeDto) {
    await this.prisma.$transaction(async (tx) => {
      await tx.loanDispute.create({ data: { loanId: loan.id, raisedById: userId, subject: dto.subject.trim(), description: dto.description.trim() } });
      await this.applications.event(tx, app.id, 'DISPUTE_RAISED', party, userId, dto.subject.trim());
    });
    const admins = await this.prisma.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { id: true } });
    await this.notifications.notifyMany(admins.map((a) => ({ userId: a.id, type: NotificationType.LOAN_UPDATE, title: 'Loan dispute to review', body: `${loan.loanNumber}: ${dto.subject.trim()}`, data: destination('/admin', { tab: 'eloan', entityType: 'loan', entityId: app.id }) })));
  }

  /** AgriConnect records the outcome. It cannot change balances, terms or the pledge: those stay with the bank. */
  async resolveDispute(adminId: string, disputeId: string, note: string) {
    const d = await this.prisma.loanDispute.findUnique({ where: { id: disputeId }, include: { loan: { include: { application: true } } } });
    if (!d) throw new NotFoundException('Dispute not found');
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.loanDispute.updateMany({ where: { id: disputeId, status: 'OPEN' }, data: { status: 'RESOLVED', resolution: note.trim(), resolvedById: adminId, resolvedAt: new Date() } });
      if (!r.count) throw new ConflictException('This dispute is already resolved.');
      await this.applications.event(tx, d.loan.applicationId, 'DISPUTE_RESOLVED', 'ADMIN', adminId, note.trim());
    });
    await this.notifications.notifyMany([
      this.applications.toBorrower(d.loan.application, 'Loan dispute resolved', note.trim().slice(0, 300)), ...(await this.applications.toBank(d.loan.application, 'Loan dispute resolved', `${d.loan.loanNumber}: ${note.trim().slice(0, 300)}`, 'loans')),
    ]);
    return { resolved: true };
  }

  // ─── VIEWS ────────────────────────────────────────────────────────────────
  private static readonly listInclude = {
    entries: true, schedule: { orderBy: { number: 'asc' as const } }, institution: { select: { id: true, name: true } }, insurancePolicy: { select: { status: true } },
    application: { select: { id: true, applicationNumber: true, productSnapshot: true, approvedTerms: true, approvedTenureMonths: true, collateralTons: true, receipt: LoanApplicationsService.include.receipt, pledge: { select: { status: true, quantityTons: true } } } },
    borrower: { select: { role: true, profile: { select: { fullName: true, businessName: true, city: true } } } },
    _count: { select: { disputes: { where: { status: 'OPEN' as const } }, payments: { where: { status: 'REPORTED' as const } } } },
  };

  figures(l: any) {
    const today = todayPk();
    const confirmed = !!l.disbursementConfirmedAt;
    const bal = balances(l.entries);
    const rows = this.rows(l.schedule);
    const state = confirmed ? scheduleState(rows, bal) : [];
    const paid = l.entries.filter((e: any) => ['PAYMENT', 'REVERSAL'].includes(e.type)).reduce((s: Dec, e: any) => s.add(e.amount), dec(0)).neg();
    const open = state.filter((r) => r.remaining.gt(0));
    const overdue = open.filter((r) => r.dueDate < today);
    return {
      outstanding: { principal: +bal.principal, markup: +bal.markup, charges: +bal.charges, total: +bal.total }, totalPaid: +paid, disbursedAmount: confirmed ? +l.principal : 0,
      nextPayment: open[0] ? { number: open[0].number, dueDate: open[0].dueDate, amount: +open[0].remaining } : null,
      overdueAmount: +overdue.reduce((s, r) => s.add(r.remaining), dec(0)), overdueDays: overdue[0] ? daysBetween(overdue[0].dueDate, today) : 0,
      schedule: rows.map((r) => {
        const s = state.find((x) => x.number === r.number);
        const total = r.principal.add(r.markup).add(r.charges);
        const left = s ? s.remaining : total;
        const status = !s ? 'PLANNED' : left.lte(0) ? 'PAID' : r.dueDate < today ? 'OVERDUE' : +r.dueDate === +today ? 'DUE' : left.lt(total) ? 'PART_PAID' : 'UPCOMING';
        return { number: r.number, dueDate: r.dueDate, principal: +r.principal, markup: +r.markup, charges: +r.charges, total: +total, remaining: +left, status };
      }),
    };
  }

  private summaryView(l: any) {
    const { entries, schedule, application, disbursementPreparedById, disbursementConfirmedById, settlementPreparedById, settlementConfirmedById, settlementS3Key, _count, insurancePolicy, ...rest } = l;
    const terms = application.approvedTerms as ApprovedTerms;
    return {
      ...rest, principal: n(l.principal), ...this.figures(l), openDisputes: _count?.disputes ?? 0, paymentsToVerify: _count?.payments ?? 0,
      applicationNumber: application.applicationNumber, productName: (application.productSnapshot as any)?.name, structure: terms?.structure, terms, tenureMonths: application.approvedTenureMonths,
      // A running loan whose required cover has ended or was cancelled. The bank decides what to do; nothing changes by itself.
      insuranceMissing: !!terms?.insuranceRequired && OPEN.includes(l.status) && (!l.insuranceValidUntil || l.insuranceValidUntil < todayPk() || (!!insurancePolicy && insurancePolicy.status !== 'ACTIVE')),
      receipt: application.receipt, pledge: application.pledge && { status: application.pledge.status, quantityTons: n(application.pledge.quantityTons) },
    };
  }

  private async detail(loanId: string, viewerId: string | null) {
    const l: any = await this.prisma.loan.findUniqueOrThrow({
      where: { id: loanId }, include: { ...LoansService.listInclude, payments: { orderBy: { createdAt: 'desc' }, include: { documents: { where: { removedAt: null } } } }, disputes: { orderBy: { createdAt: 'desc' } } },
    });
    const { payments, disputes, ...loan } = l;
    // Only what a bank needs to rely on the cover: no premium, no claim details.
    const policies = await this.prisma.insurancePolicy.findMany({ where: { loanApplicationId: l.applicationId }, orderBy: { createdAt: 'desc' }, include: { institution: { select: { name: true } } } });
    return {
      insurancePolicies: policies.map((p) => ({ id: p.id, policyNumber: p.policyNumber, applicationNumber: p.applicationNumber, insurer: p.institution.name, status: p.status, sumInsured: n(p.sumInsured), quantityTons: n(p.quantityTons), coverFrom: p.coverFrom, coverTo: p.coverTo })),
      ...this.summaryView(loan),
      preparedByMe: !!viewerId && l.disbursementPreparedById === viewerId, settlementPreparedByMe: !!viewerId && l.settlementPreparedById === viewerId,
      payments: payments.map((p: any) => ({
        id: p.id, paymentNumber: p.paymentNumber, amount: n(p.amount), paidOn: p.paidOn, reference: p.reference, note: p.note, status: p.status, reportedByBank: p.reportedByBank, enteredByMe: p.reportedById === viewerId,
        principalPart: n(p.principalPart), markupPart: n(p.markupPart), chargesPart: n(p.chargesPart), verifiedAt: p.verifiedAt, closedReason: p.closedReason, createdAt: p.createdAt,
        documents: p.documents.map((d: any) => ({ id: d.id, fileName: d.fileName })),
      })),
      entries: [...l.entries].sort((a: any, b: any) => a.entrySeq - b.entrySeq).map((e: any) => ({ id: e.id, type: e.type, component: e.component, amount: n(e.amount), description: e.description, reference: e.reference, effectiveOn: e.effectiveOn, createdAt: e.createdAt })),
      disputes: disputes.map((d: any) => ({ id: d.id, subject: d.subject, description: d.description, status: d.status, resolution: d.resolution, resolvedAt: d.resolvedAt, createdAt: d.createdAt })),
    };
  }

  async getForBorrower(userId: string, loanId: string) {
    await this.borrowerLoan(userId, loanId);
    const { preparedByMe, settlementPreparedByMe, ...d } = await this.detail(loanId, userId);
    // Details typed in but not yet confirmed by a second bank user are not a disbursement.
    return d.disbursementConfirmedAt ? d : { ...d, status: d.status === 'DISBURSEMENT_PREPARED' ? 'AWAITING_DISBURSEMENT' : d.status, disbursementDate: null, disbursementReference: null, disbursementMethod: null, startDate: null, maturityDate: null, schedule: [] };
  }
  async getForBank(userId: string, loanId: string) { await this.bankLoan(userId, loanId); return this.detail(loanId, userId); }

  private async list(where: Prisma.LoanWhereInput) {
    const rows = await this.prisma.loan.findMany({ where, orderBy: { createdAt: 'desc' }, take: 500, include: LoansService.listInclude });
    return rows.map((l) => this.summaryView(l));
  }

  async borrowerDashboard(userId: string) {
    const [loans, applications] = await Promise.all([this.list({ borrowerId: userId }), this.applications.listForBorrower(userId)]);
    const shown = loans.map((l: any) => (l.disbursementConfirmedAt ? l : { ...l, status: l.status === 'DISBURSEMENT_PREPARED' ? 'AWAITING_DISBURSEMENT' : l.status, disbursementDate: null, disbursementReference: null, disbursementMethod: null, startDate: null, maturityDate: null, schedule: [] }));
    const open = shown.filter((l) => OPEN.includes(l.status));
    const sum = (rows: any[], f: (l: any) => number) => +rows.reduce((s, l) => s.add(f(l)), dec(0));
    return {
      totals: {
        applied: applications.filter((a: any) => a.submittedAt).length, approved: applications.filter((a: any) => a.approvedAmount != null).length, active: open.length, settled: shown.filter((l) => l.status === 'SETTLED').length,
        borrowed: sum(shown, (l) => l.disbursedAmount), outstanding: sum(open, (l) => l.outstanding.total), repaid: sum(shown, (l) => l.totalPaid), overdue: sum(open, (l) => l.overdueAmount),
        upcoming: sum(open, (l) => (l.nextPayment && l.nextPayment.dueDate >= todayPk() ? l.nextPayment.amount : 0)),
      },
      applications, loans: shown,
    };
  }

  private portfolio(loans: any[]) {
    const open = loans.filter((l) => OPEN.includes(l.status));
    const sum = (f: (l: any) => number, rows = open) => +rows.reduce((s, l) => s.add(f(l)), dec(0));
    return {
      activeLoans: open.length, awaitingDisbursement: loans.filter((l) => ['AWAITING_DISBURSEMENT', 'DISBURSEMENT_PREPARED'].includes(l.status)).length, settledLoans: loans.filter((l) => l.status === 'SETTLED').length,
      defaultedLoans: loans.filter((l) => l.status === 'DEFAULTED').length, disbursed: sum((l) => l.disbursedAmount, loans), outstanding: sum((l) => l.outstanding.total), overdue: sum((l) => l.overdueAmount),
      overdueLoans: open.filter((l) => l.overdueAmount > 0).length, pledgedTons: sum((l) => (l.pledge && l.pledge.status !== 'RELEASED' ? l.pledge.quantityTons : 0), loans), openDisputes: sum((l) => l.openDisputes, loans), paymentsToVerify: sum((l) => l.paymentsToVerify, loans),
    };
  }

  async listForBank(userId: string) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK' });
    const [loans, waiting] = await Promise.all([
      this.list({ institutionId: m.institution.id }), this.prisma.loanApplication.count({ where: { institutionId: m.institution.id, status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } } }),
    ]);
    return { totals: { ...this.portfolio(loans), applicationsToReview: waiting }, loans };
  }

  // ─── ADMIN (read-only on commercial matters) ──────────────────────────────
  async adminOverview() {
    const [loans, applications, disputes, pledges] = await Promise.all([
      this.list({}),
      this.prisma.loanApplication.findMany({
        where: { submittedAt: { not: null } }, orderBy: { submittedAt: 'desc' }, take: 300,
        include: { institution: { select: { name: true } }, receipt: LoanApplicationsService.include.receipt, loan: LoanApplicationsService.include.loan, borrower: { select: { role: true, profile: { select: { fullName: true, city: true } } } } },
      }),
      this.prisma.loanDispute.findMany({ orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 100, include: { loan: { select: { id: true, loanNumber: true, applicationId: true, institution: { select: { name: true } } } } } }),
      this.pledges.adminList(),
    ]);
    return { totals: this.portfolio(loans), loans, applications: applications.map((a) => this.applications.view(a)), disputes, pledges };
  }
  async adminGet(applicationId: string) {
    const a = await this.prisma.loanApplication.findUnique({ where: { id: applicationId }, include: { ...LoanApplicationsService.include, borrower: { select: { role: true, profile: { select: { fullName: true, city: true } } } } } });
    if (!a || !a.submittedAt) throw new NotFoundException('Application not found');
    return { application: this.applications.view(a), loan: a.loan ? await this.detail(a.loan.id, null) : null };
  }
}
