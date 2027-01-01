// From draft to accepted agreement. The goods are held from the moment an application is submitted
// until it is refused, withdrawn or expires, or until the bank releases them after settlement.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { LoanApplication, LoanApplicationStatus, NotificationType, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService, NotifyInput } from '../notifications/notifications.service';
import { destination } from '../notifications/destinations';
import { SettingsService, normaliseCommodity } from '../settings/settings.service';
import { StockService } from '../stock/stock.service';
import { InstitutionsService } from '../institutions/institutions.service';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { documentData, StoredFile } from '../common/utils/files.util';
import { LoanProductsService, ProductTerms, productView } from './loan-products.service';
import { AcceptAgreementDto, ApproveApplicationDto, EligibilityDto, SaveApplicationDto, SubmitApplicationDto, UploadLoanDocumentDto } from './loans.dto';
import { collateralValue, dateOnly, dec, eligibleAmount, money, pkr, todayPk } from './loan-math.util';

type Tx = Prisma.TransactionClient;
type Party = 'BORROWER' | 'BANK' | 'WAREHOUSE' | 'ADMIN' | 'SYSTEM';
const IN_REVIEW: LoanApplicationStatus[] = ['SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED'];
export const words = (s: string) => s.toLowerCase().replace(/_/g, ' ');

export interface ApprovedTerms {
  structure: string; islamicMode: string | null; annualRatePct: number; repaymentType: any; instalmentEveryMonths: number | null; processingFee: number;
  otherCharges: { label: string; amount: number }[]; financingPct: number; pricePerTon: number; conditions: string | null;
  earlySettlementTerms: string | null; lateChargeTerms: string | null; insuranceRequired: boolean; insuranceTerms: string | null;
}

@Injectable()
export class LoanApplicationsService {
  constructor(
    private prisma: PrismaService, private storage: StorageService, private notifications: NotificationsService, private settings: SettingsService,
    private stock: StockService, private institutions: InstitutionsService, private products: LoanProductsService,
  ) {}

  // ─── SHARED ───────────────────────────────────────────────────────────────
  event(tx: Tx, applicationId: string, type: string, actorParty: Party, actorId: string | null, note?: string | null, data?: any) {
    return tx.loanEvent.create({ data: { applicationId, type, actorParty, actorId, note: note || null, data } });
  }
  toBorrower(app: { id: string; borrowerId: string }, title: string, body: string): NotifyInput {
    return { userId: app.borrowerId, type: NotificationType.LOAN_UPDATE, title, body, data: destination('/seller', { tab: 'loans', entityType: 'loan', entityId: app.id }) };
  }
  async toBank(app: { id: string; institutionId: string }, title: string, body: string, tab: 'applications' | 'loans' = 'applications'): Promise<NotifyInput[]> {
    const ids = await this.institutions.staffIds(app.institutionId);
    return ids.map((userId) => ({
      userId, type: NotificationType.LOAN_UPDATE, title, body,
      data: tab === 'loans' ? destination('/bank-portal', { tab: 'loans', entityType: 'loan', entityId: app.id }) : destination('/bank-portal', { tab: 'applications', entityType: 'loan', entityId: app.id }),
    }));
  }
  async toWarehouse(app: { id: string; receiptId: string }, title: string, body: string): Promise<NotifyInput> {
    const r = await this.prisma.warehouseReceipt.findUniqueOrThrow({ where: { id: app.receiptId }, select: { receiptNumber: true, warehouse: { select: { userId: true } } } });
    return { userId: r.warehouse.userId, type: NotificationType.LOAN_UPDATE, title, body: `${body} (receipt ${r.receiptNumber})`, data: destination('/warehouse-portal', { tab: 'pledges', entityType: 'loan', entityId: app.id }) };
  }
  /** Moves an application on, or fails if somebody else already did. */
  async move(tx: Tx, id: string, from: LoanApplicationStatus[], data: Prisma.LoanApplicationUncheckedUpdateManyInput) {
    const r = await tx.loanApplication.updateMany({ where: { id, status: { in: from } }, data });
    if (r.count) return;
    const now = await tx.loanApplication.findUnique({ where: { id }, select: { status: true } });
    throw new ConflictException(`This application is now ${words(now?.status ?? 'unavailable')}. Refresh and try again.`);
  }
  async borrowerApp(userId: string, id: string) {
    const app = await this.prisma.loanApplication.findUnique({ where: { id } });
    if (!app || app.borrowerId !== userId) throw new NotFoundException('Application not found');
    return app;
  }
  /** A bank only ever sees its own applications, and only once they have been submitted. */
  async bankApp(institutionId: string, id: string) {
    const app = await this.prisma.loanApplication.findUnique({ where: { id } });
    if (!app || app.institutionId !== institutionId || !app.submittedAt) throw new NotFoundException('Application not found');
    return app;
  }

  // ─── PLEDGE ───────────────────────────────────────────────────────────────
  private async pledge(tx: Tx, app: LoanApplication, tonsHeld: Prisma.Decimal, userId: string) {
    const receipt = await tx.warehouseReceipt.findUniqueOrThrow({ where: { id: app.receiptId } });
    const hold = await this.stock.hold(tx, { receiptId: app.receiptId, kind: 'LOAN_PLEDGE', quantity: tonsHeld, referenceType: 'loan_application', referenceId: app.id, actorId: userId });
    await tx.loanPledge.create({
      data: {
        applicationId: app.id, receiptId: app.receiptId, warehouseId: receipt.warehouseId, holdId: hold.id, quantityTons: tonsHeld,
        events: { create: { type: 'CREATED', tonsBefore: 0, tonsAfter: tonsHeld, actorId: userId, note: 'Held when the application was submitted' } },
      },
    });
    await tx.warehouseReceipt.update({ where: { id: app.receiptId }, data: { status: 'UNDER_LIEN' } });
  }

  /** Frees the goods of an application that will not become a loan. */
  async cancelPledge(tx: Tx, app: { id: string; receiptId: string }, actorId: string | null, note: string) {
    await this.stock.lock(tx, app.receiptId);
    const p = await tx.loanPledge.findUnique({ where: { applicationId: app.id } });
    if (!p || p.status === 'RELEASED') return;
    await this.stock.release(tx, 'loan_application', app.id, actorId);
    await tx.loanPledge.update({ where: { id: p.id }, data: { status: 'RELEASED', quantityTons: 0, releasedAt: new Date() } });
    await tx.loanPledgeEvent.create({ data: { pledgeId: p.id, type: 'CANCELLED', tonsBefore: p.quantityTons, tonsAfter: 0, actorId, note } });
    await tx.warehouseReceipt.updateMany({ where: { id: app.receiptId, status: 'UNDER_LIEN' }, data: { status: 'ACTIVE' } });
  }

  // ─── ELIGIBILITY ──────────────────────────────────────────────────────────
  /** Everything that would stop this application, and the indicative amount. Always recalculated by the server. */
  async assess(db: Tx | PrismaService, userId: string, role: string, p: ProductTerms, receiptId: string, ignoreApplicationId?: string) {
    const receipt = await db.warehouseReceipt.findUnique({ where: { id: receiptId }, include: { warehouse: true } });
    if (!receipt || receipt.ownerId !== userId) throw new NotFoundException('Receipt not found');
    const price = await db.commodityPrice.findUnique({ where: { commodity: normaliseCommodity(receipt.commodity) } });
    const pos = await this.stock.position(db, receiptId);
    const sales = await this.stock.liveSales(db, receiptId);
    const problems: string[] = [];
    if (!p.eligibleRoles.includes(role)) problems.push('This product is not offered to your type of account.');
    if (!p.eligibleCommodities.includes(normaliseCommodity(receipt.commodity))) problems.push(`This bank does not finance ${receipt.commodity} under this product.`);
    const held = await db.loanApplication.count({ where: { receiptId, id: { not: ignoreApplicationId }, pledge: { status: { not: 'RELEASED' } } } });
    if (held || pos.legacyLien) problems.push('These goods are already pledged for another loan.');
    else if (receipt.status !== 'ACTIVE') problems.push(`This receipt is ${words(receipt.status)}.`);
    else if (!pos.consistent) problems.push('The stock records for this receipt need to be reviewed by AgriConnect first.');
    else if (pos.balance.lte(0)) problems.push('There is no stock left on this receipt.');
    else if (!pos.available.eq(pos.balance)) problems.push('Part of these goods is reserved for an auction or waiting to be released. Finish or cancel that first.');
    if (receipt.expiryDate <= new Date()) problems.push('The storage period on this receipt has ended. Ask the warehouse about renewing it.');
    if (sales.listings || sales.orders) problems.push('These goods are listed for sale or part of an open order. Pause the listing or finish the order first.');
    if (p.requiresVerifiedWarehouse && !receipt.warehouse.isVerified) problems.push('This bank only accepts goods in a warehouse verified by AgriConnect.');
    const accredited = !!receipt.warehouse.accreditationNumber && (!receipt.warehouse.accreditationExpiresAt || receipt.warehouse.accreditationExpiresAt > new Date());
    if (p.requiresAccreditedWarehouse && !accredited) problems.push('This bank only accepts goods in an accredited warehouse.');
    if (p.requiresEwr && !receipt.externalEwrNumber) problems.push('This bank needs an electronic warehouse receipt (EWR) number. Ask your warehouse to add it.');
    if (!price) problems.push(`AgriConnect has not set a reference price for ${receipt.commodity} yet.`);
    else if (p.maxPriceAgeDays && +new Date() - +price.updatedAt > p.maxPriceAgeDays * 86_400_000) problems.push(`The reference price for ${receipt.commodity} is older than this bank accepts.`);
    const value = price ? collateralValue(pos.balance, price.pricePerTon) : money(0);
    const eligible = eligibleAmount(value, p.financingPct, p.maxAmount);
    if (price && eligible.lt(p.minAmount)) problems.push(`The most this product could finance is ${pkr(eligible)}, below its minimum of ${pkr(p.minAmount)}.`);
    return { receipt, pos, price, value, eligible, problems, accredited };
  }

  private async liveProduct(productId: string) {
    if (!(await this.settings.getEloanEnabled())) throw new BadRequestException('eLoan is not open for new applications yet.');
    const p = await this.prisma.loanProduct.findFirst({ where: { id: productId, ...this.products.liveWhere() }, include: { institution: { select: { name: true } } } });
    if (!p) throw new NotFoundException('This financing product is no longer available.');
    return p;
  }

  async eligibility(user: { id: string; role: string }, dto: EligibilityDto) {
    const p = productView(await this.liveProduct(dto.productId));
    const a = await this.assess(this.prisma, user.id, user.role, p, dto.receiptId);
    return {
      indicative: true, eligible: !a.problems.length, problems: a.problems, collateralTons: +a.pos.balance, pricePerTon: a.price ? +a.price.pricePerTon : null, priceDate: a.price?.updatedAt ?? null,
      collateralValue: +a.value, financingPct: p.financingPct, eligibleAmount: a.problems.length ? 0 : +a.eligible,
      storageEndsOn: a.receipt.expiryDate, warehouse: { name: a.receipt.warehouse.name, city: a.receipt.warehouse.city, isVerified: a.receipt.warehouse.isVerified, accredited: a.accredited },
    };
  }

  // ─── BORROWER ─────────────────────────────────────────────────────────────
  private async draftData(user: { id: string; role: string }, dto: SaveApplicationDto) {
    const product = await this.liveProduct(dto.productId);
    const p = productView(product);
    const a = await this.assess(this.prisma, user.id, user.role, p, dto.receiptId);
    if (a.problems.length) throw new BadRequestException(a.problems[0]);
    this.checkRequest(p, dto.requestedAmount, dto.requestedTenureMonths, a.eligible);
    return {
      institutionId: product.institutionId, productId: product.id, productVersion: product.version, productSnapshot: JSON.parse(JSON.stringify(p)), receiptId: dto.receiptId,
      collateralTons: a.pos.balance, assessedPricePerTon: a.price!.pricePerTon, assessedPriceDate: a.price!.updatedAt, assessedValue: a.value, eligibleAmount: a.eligible,
      requestedAmount: dto.requestedAmount, requestedTenureMonths: dto.requestedTenureMonths, purpose: dto.purpose.trim(),
    };
  }
  private checkRequest(p: ProductTerms, amount: any, months: number, eligible: Prisma.Decimal) {
    if (dec(amount).lt(p.minAmount)) throw new BadRequestException(`The minimum for this product is ${pkr(p.minAmount)}.`);
    if (dec(amount).gt(eligible)) throw new BadRequestException(`The most you can request against these goods is ${pkr(eligible)}.`);
    if (months < p.minTenureMonths || months > p.maxTenureMonths) throw new BadRequestException(`Choose a tenure between ${p.minTenureMonths} and ${p.maxTenureMonths} months.`);
  }

  /** Saving a draft holds nothing. The same Idempotency-Key returns the draft already created. */
  async createDraft(user: { id: string; role: string }, dto: SaveApplicationDto, key?: string) {
    const existing = key && (await this.prisma.loanApplication.findUnique({ where: { borrowerId_clientRequestId: { borrowerId: user.id, clientRequestId: key } } }));
    if (existing) return this.getForBorrower(user.id, existing.id);
    const data = await this.draftData(user, dto);
    try {
      const app = await this.prisma.$transaction(async (tx) => {
        const row = await tx.loanApplication.create({ data: { ...data, borrowerId: user.id, clientRequestId: key || null, applicationNumber: `TMP-${randomUUID()}` } });
        return tx.loanApplication.update({ where: { id: row.id }, data: { applicationNumber: formatDocumentNumber('LAP', row.applicationSeq, row.createdAt) } });
      });
      return this.getForBorrower(user.id, app.id);
    } catch (e: any) {
      if (e?.code !== 'P2002' || !key) throw e;
      const row = await this.prisma.loanApplication.findUniqueOrThrow({ where: { borrowerId_clientRequestId: { borrowerId: user.id, clientRequestId: key } } });
      return this.getForBorrower(user.id, row.id);
    }
  }

  async updateDraft(user: { id: string; role: string }, id: string, dto: SaveApplicationDto) {
    await this.borrowerApp(user.id, id);
    const data = await this.draftData(user, dto);
    await this.prisma.$transaction((tx) => this.move(tx, id, ['DRAFT'], data));
    return this.getForBorrower(user.id, id);
  }

  async submit(user: { id: string; role: string }, id: string, dto: SubmitApplicationDto) {
    if (dto.declaration !== true || dto.kycConsent !== true) throw new BadRequestException('Confirm both statements to submit.');
    const app = await this.borrowerApp(user.id, id);
    const product = await this.liveProduct(app.productId);
    if (app.status === 'DRAFT' && product.version !== app.productVersion) throw new ConflictException('The bank changed this product since you started. Review the new terms and save your application again.');
    const p = productView(product);
    const docs = await this.prisma.loanDocument.findMany({ where: { applicationId: id, removedAt: null, kind: 'BORROWER_DOCUMENT' }, select: { label: true } });
    const missing = p.requiredDocuments.filter((l) => !docs.some((d) => d.label.toLowerCase() === l.toLowerCase()));
    if (missing.length) throw new BadRequestException(`Add the documents this bank needs: ${missing.join(', ')}.`);
    await this.prisma.$transaction(async (tx) => {
      // Receipt lock first: two applications, or an application and a gate-out, cannot both take the goods.
      await this.stock.lock(tx, app.receiptId);
      const a = await this.assess(tx, user.id, user.role, p, app.receiptId, id);
      if (a.problems.length) throw new BadRequestException(a.problems[0]);
      this.checkRequest(p, app.requestedAmount, app.requestedTenureMonths, a.eligible);
      const now = new Date();
      await this.move(tx, id, ['DRAFT'], {
        status: 'SUBMITTED', submittedAt: now, declarationAt: now, kycConsentAt: now, collateralTons: a.pos.balance, assessedPricePerTon: a.price!.pricePerTon,
        assessedPriceDate: a.price!.updatedAt, assessedValue: a.value, eligibleAmount: a.eligible,
      });
      await this.pledge(tx, app, a.pos.balance, user.id);
      await this.event(tx, id, 'SUBMITTED', 'BORROWER', user.id, null, { requestedAmount: +app.requestedAmount });
    }, { timeout: 15000 });
    await this.notifications.notifyMany([
      ...(await this.toBank(app, 'New loan application', `${app.applicationNumber} for ${pkr(+app.requestedAmount)} is ready for review.`)),
      this.toBorrower(app, 'Loan application submitted', `${app.applicationNumber} was sent to ${product.institution.name}. Your goods stay on hold while the bank decides.`),
      await this.toWarehouse(app, 'Goods on hold for a loan application', 'Do not release these goods'),
    ]);
    return this.getForBorrower(user.id, id);
  }

  async withdraw(userId: string, id: string) {
    const app = await this.borrowerApp(userId, id);
    await this.prisma.$transaction(async (tx) => {
      // After the agreement is accepted the bank may already have sent money, so only the bank can cancel.
      if (app.status === 'ACCEPTED') throw new BadRequestException('You already accepted the agreement. Ask the bank to cancel the loan.');
      await this.stock.lock(tx, app.receiptId); // receipt first, as in submit()
      await this.move(tx, id, ['DRAFT', ...IN_REVIEW, 'APPROVED'], { status: 'WITHDRAWN', closedAt: new Date() });
      await this.cancelPledge(tx, app, userId, 'Application withdrawn');
      await this.event(tx, id, 'WITHDRAWN', 'BORROWER', userId);
    });
    if (app.submittedAt) {
      await this.notifications.notifyMany([...(await this.toBank(app, 'Loan application withdrawn', `${app.applicationNumber} was withdrawn by the borrower.`)), await this.toWarehouse(app, 'Loan hold removed', 'These goods are no longer on hold for a loan')]);
    }
    return this.getForBorrower(userId, id);
  }

  async respond(userId: string, id: string, note: string) {
    const app = await this.borrowerApp(userId, id);
    await this.prisma.$transaction(async (tx) => {
      await this.move(tx, id, ['INFO_REQUESTED'], { status: 'UNDER_REVIEW' });
      await this.event(tx, id, 'INFO_PROVIDED', 'BORROWER', userId, note.trim());
    });
    await this.notifications.notifyMany(await this.toBank(app, 'Borrower replied', `${app.applicationNumber}: more information was provided.`));
    return this.getForBorrower(userId, id);
  }

  /** The borrower accepts one exact document. Accepting creates the loan, still undisbursed. */
  async acceptAgreement(userId: string, id: string, dto: AcceptAgreementDto) {
    if (dto.accept !== true) throw new BadRequestException('You must accept the agreement to continue.');
    const app = await this.borrowerApp(userId, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "loan_applications" WHERE "id" = ${id} FOR UPDATE`;
      const current = await tx.loanApplication.findUniqueOrThrow({ where: { id } });
      if (current.status !== 'APPROVED') throw new ConflictException(`This application is now ${words(current.status)}. Refresh and try again.`);
      if (current.approvalValidUntil && dateOnly(current.approvalValidUntil) < todayPk()) throw new BadRequestException('This approval has expired. Contact the bank.');
      const latest = await tx.loanDocument.findFirst({ where: { applicationId: id, kind: 'AGREEMENT', removedAt: null }, orderBy: { createdAt: 'desc' } });
      if (!latest) throw new BadRequestException('The bank has not uploaded the agreement yet.');
      if (latest.id !== dto.agreementDocumentId) throw new ConflictException('The bank uploaded a newer agreement. Read that one before accepting.');
      await this.move(tx, id, ['APPROVED'], { status: 'ACCEPTED', acceptedAt: new Date(), agreementDocumentId: latest.id });
      const loan = await tx.loan.create({ data: { loanNumber: `TMP-${randomUUID()}`, applicationId: id, borrowerId: userId, institutionId: app.institutionId, principal: current.approvedAmount! } });
      await tx.loan.update({ where: { id: loan.id }, data: { loanNumber: formatDocumentNumber('LN', loan.loanSeq, loan.createdAt) } });
      await this.event(tx, id, 'AGREEMENT_ACCEPTED', 'BORROWER', userId, null, { agreementDocumentId: latest.id, fileName: latest.fileName });
    });
    await this.notifications.notifyMany([
      ...(await this.toBank(app, 'Agreement accepted', `${app.applicationNumber}: disburse once the warehouse confirms the pledge.`, 'loans')),
      await this.toWarehouse(app, 'Confirm a loan pledge', 'Confirm that you hold these goods for the bank'),
    ]);
    return this.getForBorrower(userId, id);
  }

  // ─── BANK ─────────────────────────────────────────────────────────────────
  async startReview(userId: string, id: string) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK' });
    const app = await this.bankApp(m.institution.id, id);
    await this.prisma.$transaction(async (tx) => {
      await this.move(tx, id, ['SUBMITTED'], { status: 'UNDER_REVIEW' });
      await this.event(tx, id, 'REVIEW_STARTED', 'BANK', userId);
    });
    await this.notifications.notify(this.toBorrower(app, 'Your loan application is being reviewed', `${m.institution.name} started reviewing ${app.applicationNumber}.`));
    return this.getForBank(userId, id);
  }

  async requestInfo(userId: string, id: string, note: string) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK' });
    const app = await this.bankApp(m.institution.id, id);
    await this.prisma.$transaction(async (tx) => {
      await this.move(tx, id, ['SUBMITTED', 'UNDER_REVIEW'], { status: 'INFO_REQUESTED' });
      await this.event(tx, id, 'INFO_REQUESTED', 'BANK', userId, note.trim());
    });
    await this.notifications.notify(this.toBorrower(app, 'The bank needs more information', `${m.institution.name}: ${note.trim().slice(0, 300)}`));
    return this.getForBank(userId, id);
  }

  async approve(userId: string, id: string, dto: ApproveApplicationDto) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK', roles: ['APPROVER', 'MANAGER'], business: true });
    const app = await this.bankApp(m.institution.id, id);
    const p = app.productSnapshot as unknown as ProductTerms;
    const validUntil = dateOnly(dto.validUntil);
    if (validUntil < todayPk()) throw new BadRequestException('The approval must be valid until today or later.');
    if (dec(dto.approvedAmount).gt(app.requestedAmount)) throw new BadRequestException(`The borrower asked for ${pkr(+app.requestedAmount)}. You cannot approve more than that.`);
    const price = dto.bankPricePerTon ?? +app.assessedPricePerTon;
    const limit = eligibleAmount(collateralValue(app.collateralTons, price), p.financingPct, p.maxAmount);
    if (dec(dto.approvedAmount).gt(limit)) throw new BadRequestException(`At ${pkr(price)} per ton and ${p.financingPct}% financing, the most you can approve is ${pkr(limit)}.`);
    const terms: ApprovedTerms = {
      structure: p.structure, islamicMode: p.islamicMode, annualRatePct: dto.annualRatePct, repaymentType: p.repaymentType, instalmentEveryMonths: p.instalmentEveryMonths, processingFee: dto.processingFee,
      otherCharges: p.otherCharges, financingPct: p.financingPct, pricePerTon: price, conditions: dto.conditions?.trim() || null, earlySettlementTerms: p.earlySettlementTerms,
      lateChargeTerms: p.lateChargeTerms, insuranceRequired: p.insuranceRequired, insuranceTerms: p.insuranceTerms,
    };
    await this.prisma.$transaction(async (tx) => {
      await this.move(tx, id, ['SUBMITTED', 'UNDER_REVIEW'], {
        status: 'APPROVED', approvedAmount: dto.approvedAmount, approvedTenureMonths: dto.approvedTenureMonths, approvedTerms: terms as any, bankPricePerTon: dto.bankPricePerTon ?? null,
        approvalValidUntil: validUntil, decidedAt: new Date(), decidedById: userId,
      });
      await this.event(tx, id, 'APPROVED', 'BANK', userId, terms.conditions, { approvedAmount: dto.approvedAmount, approvedTenureMonths: dto.approvedTenureMonths, annualRatePct: dto.annualRatePct });
    });
    await this.notifications.notify(this.toBorrower(app, 'Your loan was approved', `${m.institution.name} approved ${pkr(dto.approvedAmount)}. No money has been sent yet: read and accept the agreement first.`));
    return this.getForBank(userId, id);
  }

  async reject(userId: string, id: string, note: string) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK', roles: ['APPROVER', 'MANAGER'] });
    const app = await this.bankApp(m.institution.id, id);
    await this.prisma.$transaction(async (tx) => {
      await this.stock.lock(tx, app.receiptId); // receipt first, as in submit()
      await this.move(tx, id, IN_REVIEW, { status: 'REJECTED', decidedAt: new Date(), decidedById: userId, decisionNote: note.trim(), closedAt: new Date() });
      await this.cancelPledge(tx, app, userId, 'Application declined by the bank');
      await this.event(tx, id, 'REJECTED', 'BANK', userId, note.trim());
    });
    await this.notifications.notifyMany([
      this.toBorrower(app, 'Your loan was not approved', `${m.institution.name}: ${note.trim().slice(0, 300)}. Your goods are no longer on hold.`), await this.toWarehouse(app, 'Loan hold removed', 'These goods are no longer on hold for a loan'),
    ]);
    return this.getForBank(userId, id);
  }

  /** Scheduled: approvals the borrower did not accept in time. */
  async expireApprovals() {
    const rows = await this.prisma.loanApplication.findMany({ where: { status: 'APPROVED', approvalValidUntil: { lt: todayPk() } }, take: 200 });
    for (const app of rows) {
      const done = await this.prisma.$transaction(async (tx) => {
        await this.stock.lock(tx, app.receiptId);
        await this.move(tx, app.id, ['APPROVED'], { status: 'EXPIRED', closedAt: new Date() });
        await this.cancelPledge(tx, app, null, 'Approval expired');
        await this.event(tx, app.id, 'EXPIRED', 'SYSTEM', null);
        return true;
      }).catch((e) => { if (e instanceof ConflictException) return false; throw e; });
      if (done) await this.notifications.notifyMany([this.toBorrower(app, 'Your loan approval expired', `${app.applicationNumber} was not accepted in time. Your goods are no longer on hold.`), ...(await this.toBank(app, 'Loan approval expired', app.applicationNumber))]);
    }
    return rows.length;
  }

  // ─── DOCUMENTS ────────────────────────────────────────────────────────────
  private docView({ s3Key, uploadedById, ...d }: any) { return d; }

  async addBorrowerDocument(userId: string, id: string, dto: UploadLoanDocumentDto, file: StoredFile | undefined) {
    const app = await this.borrowerApp(userId, id);
    if (!['DRAFT', ...IN_REVIEW].includes(app.status)) throw new BadRequestException('Documents can no longer be added to this application.');
    if ((await this.prisma.loanDocument.count({ where: { applicationId: id, removedAt: null, kind: 'BORROWER_DOCUMENT' } })) >= 30) throw new BadRequestException('An application can have at most 30 documents.');
    return this.docView(await this.prisma.loanDocument.create({ data: { ...documentData(file), applicationId: id, kind: 'BORROWER_DOCUMENT', label: dto.label.trim(), uploadedById: userId } }));
  }

  async removeBorrowerDocument(userId: string, id: string, docId: string) {
    const app = await this.borrowerApp(userId, id);
    if (app.status !== 'DRAFT') throw new BadRequestException('Submitted documents are part of the application and stay with it.');
    const r = await this.prisma.loanDocument.updateMany({ where: { id: docId, applicationId: id, removedAt: null, kind: 'BORROWER_DOCUMENT' }, data: { removedAt: new Date() } });
    if (!r.count) throw new NotFoundException('Document not found');
    return { removed: true };
  }

  async addBankDocument(userId: string, id: string, dto: UploadLoanDocumentDto, file: StoredFile | undefined) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK' });
    const app = await this.bankApp(m.institution.id, id);
    const kind = dto.kind ?? 'OTHER';
    const data = documentData(file);
    const doc = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "loan_applications" WHERE "id" = ${id} FOR UPDATE`;
      const { status } = await tx.loanApplication.findUniqueOrThrow({ where: { id } });
      if (kind === 'AGREEMENT' && status !== 'APPROVED') throw new BadRequestException(status === 'ACCEPTED' ? 'The borrower already accepted the agreement, so it cannot be replaced.' : 'Approve the application before uploading the agreement.');
      const d = await tx.loanDocument.create({ data: { ...data, applicationId: id, kind, label: dto.label.trim(), uploadedById: userId } });
      await this.event(tx, id, 'BANK_DOCUMENT_ADDED', 'BANK', userId, null, { documentId: d.id, kind, fileName: d.fileName });
      return d;
    });
    await this.notifications.notify(this.toBorrower(app, kind === 'AGREEMENT' ? 'Your loan agreement is ready' : 'The bank added a document', `${app.applicationNumber}: ${dto.label.trim()}`));
    return this.docView(doc);
  }

  async documentUrl(user: { id: string }, id: string, docId: string) {
    const doc = await this.prisma.loanDocument.findFirst({ where: { id: docId, applicationId: id, removedAt: null }, include: { application: true } });
    const app = doc?.application;
    const member = app && app.borrowerId !== user.id && app.submittedAt ? await this.prisma.institutionMember.findFirst({ where: { userId: user.id, isActive: true, institutionId: app.institutionId } }) : null;
    if (!doc || !app || (app.borrowerId !== user.id && !member)) throw new NotFoundException('Document not found');
    if (member) await this.institutions.requireMember(user.id, { type: 'BANK' });
    return { url: await this.storage.getPresignedUrl(doc.s3Key, 300), fileName: doc.fileName, mimeType: doc.mimeType };
  }

  // ─── IDENTITY DETAILS (bank, with the borrower's consent, every view logged) ─
  private async kycApp(userId: string, id: string) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK' });
    const app = await this.bankApp(m.institution.id, id);
    if (!app.kycConsentAt || ![...IN_REVIEW, 'APPROVED', 'ACCEPTED'].includes(app.status)) throw new ForbiddenException('Identity details are only available while an application or loan is open.');
    return app;
  }

  async kyc(userId: string, id: string) {
    const app = await this.kycApp(userId, id);
    await this.prisma.$transaction((tx) => this.event(tx, id, 'KYC_VIEWED', 'BANK', userId));
    const u = await this.prisma.user.findUniqueOrThrow({
      where: { id: app.borrowerId },
      select: {
        phoneNumber: true, email: true, role: true, kycStatus: true, kycApprovedAt: true, createdAt: true, kycDocuments: { select: { id: true, docType: true, status: true, createdAt: true } },
        profile: { select: { fullName: true, cnicNumber: true, dateOfBirth: true, address: true, city: true, province: true, businessName: true, ntnNumber: true, farmSizeAcres: true, farmLocation: true, cropsGrown: true } },
      },
    });
    return u;
  }

  async kycDocumentUrl(userId: string, id: string, docId: string) {
    const app = await this.kycApp(userId, id);
    const doc = await this.prisma.kycDocument.findFirst({ where: { id: docId, userId: app.borrowerId } });
    if (!doc || !this.storage.isBucketKey(doc.s3Key)) throw new NotFoundException('Document not found');
    await this.prisma.$transaction((tx) => this.event(tx, id, 'KYC_DOCUMENT_OPENED', 'BANK', userId, null, { docType: doc.docType }));
    return { url: await this.storage.getPresignedUrl(doc.s3Key!, 120), docType: doc.docType };
  }

  // ─── VIEWS ────────────────────────────────────────────────────────────────
  static readonly include = {
    institution: { select: { id: true, name: true, status: true } },
    receipt: { select: { id: true, receiptNumber: true, commodity: true, variety: true, qualityMetrics: true, entryDate: true, expiryDate: true, externalEwrNumber: true, warehouse: { select: { id: true, name: true, city: true, isVerified: true, accreditationNumber: true, accreditationExpiresAt: true } } } },
    documents: { where: { removedAt: null }, orderBy: { createdAt: 'asc' as const } },
    pledge: { include: { releases: { orderBy: { instructedAt: 'desc' as const } }, events: { orderBy: { createdAt: 'desc' as const } } } },
    events: { orderBy: { createdAt: 'desc' as const } },
    loan: { select: { id: true, loanNumber: true, status: true } },
  };

  view(a: any) {
    const n = (v: any) => (v == null ? null : Number(v));
    return {
      ...a, collateralTons: n(a.collateralTons), assessedPricePerTon: n(a.assessedPricePerTon), assessedValue: n(a.assessedValue), eligibleAmount: n(a.eligibleAmount), requestedAmount: n(a.requestedAmount),
      approvedAmount: n(a.approvedAmount), bankPricePerTon: n(a.bankPricePerTon), clientRequestId: undefined, decidedById: undefined,
      documents: a.documents?.map((d: any) => this.docView(d)), events: a.events?.map(({ actorId, ...e }: any) => e),
      pledge: a.pledge && {
        id: a.pledge.id, status: a.pledge.status, quantityTons: n(a.pledge.quantityTons), acknowledgedAt: a.pledge.acknowledgedAt, releasedAt: a.pledge.releasedAt,
        releases: a.pledge.releases?.map((r: any) => ({ id: r.id, releaseNumber: r.releaseNumber, quantityTons: n(r.quantityTons), isFinal: r.isFinal, status: r.status, instructedAt: r.instructedAt, acknowledgedAt: r.acknowledgedAt, note: r.note })),
        events: a.pledge.events?.map((e: any) => ({ id: e.id, type: e.type, tonsBefore: n(e.tonsBefore), tonsAfter: n(e.tonsAfter), note: e.note, createdAt: e.createdAt })),
      },
    };
  }

  async getForBorrower(userId: string, id: string) {
    await this.borrowerApp(userId, id);
    const a = await this.prisma.loanApplication.findUniqueOrThrow({ where: { id }, include: LoanApplicationsService.include });
    // Who at the bank looked at identity documents is the bank's own audit trail, but the borrower may know that it happened.
    return this.view(a);
  }

  async listForBorrower(userId: string) {
    const rows = await this.prisma.loanApplication.findMany({ where: { borrowerId: userId }, orderBy: { createdAt: 'desc' }, take: 200, include: { institution: LoanApplicationsService.include.institution, receipt: LoanApplicationsService.include.receipt, loan: LoanApplicationsService.include.loan } });
    return rows.map((a) => this.view(a));
  }

  async getForBank(userId: string, id: string) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK' });
    await this.bankApp(m.institution.id, id);
    const a = await this.prisma.loanApplication.findUniqueOrThrow({
      where: { id }, include: { ...LoanApplicationsService.include, borrower: { select: { role: true, createdAt: true, profile: { select: { fullName: true, businessName: true, city: true, province: true } } } } },
    });
    const [listings, otherLoans] = await Promise.all([
      // Listings that are not linked to a receipt cannot be blocked automatically, so the bank is told about them.
      this.prisma.product.count({ where: { sellerId: a.borrowerId, status: { in: ['ACTIVE', 'UNDER_OFFER'] }, OR: [{ category: { equals: a.receipt.commodity, mode: 'insensitive' } }, { name: { contains: a.receipt.commodity, mode: 'insensitive' } }] } }),
      this.prisma.loan.count({ where: { borrowerId: a.borrowerId, applicationId: { not: id }, status: { in: ['AWAITING_DISBURSEMENT', 'DISBURSEMENT_PREPARED', 'ACTIVE', 'DEFAULTED'] } } }),
    ]);
    const tenure = a.approvedTenureMonths ?? a.requestedTenureMonths;
    return { ...this.view(a), warnings: [
      ...(listings ? [`The borrower has ${listings} live listing${listings > 1 ? 's' : ''} that may be for the same goods.`] : []),
      ...(otherLoans ? [`The borrower has ${otherLoans} other open loan${otherLoans > 1 ? 's' : ''} on AgriConnect.`] : []),
      ...(+a.receipt.expiryDate < +new Date() + tenure * 30 * 86_400_000 ? [`Storage ends on ${a.receipt.expiryDate.toISOString().slice(0, 10)}, before the loan would mature.`] : []),
    ] };
  }

  async listForBank(userId: string, status?: string) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK' });
    const rows = await this.prisma.loanApplication.findMany({
      where: { institutionId: m.institution.id, submittedAt: { not: null }, ...(status && status in LoanApplicationStatus && { status: status as LoanApplicationStatus }) }, orderBy: { submittedAt: 'desc' }, take: 300,
      include: { receipt: LoanApplicationsService.include.receipt, loan: LoanApplicationsService.include.loan, borrower: { select: { role: true, profile: { select: { fullName: true, businessName: true, city: true } } } } },
    });
    return rows.map((a) => this.view(a));
  }
}
