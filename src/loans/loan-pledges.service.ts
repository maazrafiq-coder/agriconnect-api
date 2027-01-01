// The goods behind a loan. The bank decides; the warehouse holding the goods confirms.
// The warehouse sees which goods, how much and for which bank - never the loan amount or terms.
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StockService, tons } from '../stock/stock.service';
import { InstitutionsService } from '../institutions/institutions.service';
import { normaliseCommodity } from '../settings/settings.service';
import { formatDocumentNumber } from '../common/utils/document-number.util';
import { ApprovedTerms, LoanApplicationsService } from './loan-applications.service';
import { PartialReleaseDto, WarehouseAccreditationDto } from './loans.dto';
import { balances, collateralValue, dec, eligibleAmount, pkr } from './loan-math.util';

type Tx = Prisma.TransactionClient;
const include = {
  application: { select: { id: true, applicationNumber: true, status: true, borrowerId: true, institutionId: true, receiptId: true, institution: { select: { name: true } }, borrower: { select: { profile: { select: { fullName: true, businessName: true } } } }, loan: { select: { id: true, loanNumber: true, status: true } } } },
  receipt: { select: { id: true, receiptNumber: true, commodity: true, variety: true, expiryDate: true, externalEwrNumber: true } },
  warehouse: { select: { id: true, name: true, city: true, userId: true } },
  releases: { orderBy: { instructedAt: 'desc' as const } },
  events: { orderBy: { createdAt: 'desc' as const } },
};

@Injectable()
export class LoanPledgesService {
  constructor(
    private prisma: PrismaService, private notifications: NotificationsService, private stock: StockService, private institutions: InstitutionsService, private applications: LoanApplicationsService,
  ) {}

  private view(p: any) {
    const b = p.application.borrower?.profile;
    return {
      id: p.id, status: p.status, quantityTons: +p.quantityTons, acknowledgedAt: p.acknowledgedAt, releasedAt: p.releasedAt, createdAt: p.createdAt, applicationId: p.application.id, applicationNumber: p.application.applicationNumber,
      bank: p.application.institution.name, borrower: b?.businessName || b?.fullName || 'Borrower', receipt: p.receipt, warehouse: { id: p.warehouse.id, name: p.warehouse.name, city: p.warehouse.city }, loan: p.application.loan,
      needsAcknowledgement: p.status === 'HELD' && p.application.status === 'ACCEPTED',
      releases: p.releases.map((r: any) => ({ id: r.id, releaseNumber: r.releaseNumber, quantityTons: +r.quantityTons, isFinal: r.isFinal, status: r.status, note: r.note, instructedAt: r.instructedAt, acknowledgedAt: r.acknowledgedAt })),
      events: p.events.map((e: any) => ({ id: e.id, type: e.type, tonsBefore: +e.tonsBefore, tonsAfter: +e.tonsAfter, note: e.note, createdAt: e.createdAt })),
    };
  }
  private async own(operatorId: string, pledgeId: string) {
    const p = await this.prisma.loanPledge.findUnique({ where: { id: pledgeId }, include });
    if (!p || p.warehouse.userId !== operatorId) throw new NotFoundException('Pledge not found');
    return p;
  }
  /** Locks the receipt, then returns the pledge as it is now. */
  private async lock(tx: Tx, p: { id: string; receiptId: string }) {
    const position = await this.stock.lock(tx, p.receiptId);
    return { pledge: await tx.loanPledge.findUniqueOrThrow({ where: { id: p.id } }), position };
  }

  async listForWarehouse(operatorId: string) {
    const rows = await this.prisma.loanPledge.findMany({ where: { warehouse: { userId: operatorId } }, include, orderBy: { createdAt: 'desc' }, take: 300 });
    return rows.map((p) => this.view(p));
  }
  async adminList() {
    const rows = await this.prisma.loanPledge.findMany({ where: { status: { not: 'RELEASED' } }, include, orderBy: { createdAt: 'desc' }, take: 300 });
    return rows.map((p) => this.view(p));
  }

  async acknowledge(operatorId: string, pledgeId: string) {
    const p = await this.own(operatorId, pledgeId);
    await this.prisma.$transaction(async (tx) => {
      const { pledge, position } = await this.lock(tx, p);
      if (pledge.status !== 'HELD') throw new ConflictException('This pledge was already confirmed or released.');
      const app = await tx.loanApplication.findUniqueOrThrow({ where: { id: p.applicationId } });
      if (app.status !== 'ACCEPTED') throw new BadRequestException('Wait until the borrower accepts the loan agreement.');
      if (position.balance.lt(pledge.quantityTons)) throw new BadRequestException('Less stock is recorded on this receipt than was pledged. Report a problem instead.');
      await tx.loanPledge.update({ where: { id: p.id }, data: { status: 'PLEDGED', acknowledgedAt: new Date(), acknowledgedById: operatorId } });
      await tx.loanPledgeEvent.create({ data: { pledgeId: p.id, type: 'ACKNOWLEDGED', tonsBefore: pledge.quantityTons, tonsAfter: pledge.quantityTons, actorId: operatorId } });
      await this.applications.event(tx, p.applicationId, 'PLEDGE_CONFIRMED', 'WAREHOUSE', operatorId);
    });
    await this.notifications.notifyMany([
      ...(await this.applications.toBank(p.application, 'Warehouse confirmed the pledge', `${p.application.applicationNumber}: ${+p.quantityTons} tons held at ${p.warehouse.name}. You can disburse.`, 'loans')),
      this.applications.toBorrower(p.application, 'Warehouse confirmed your pledge', `${p.warehouse.name} is holding ${+p.quantityTons} tons for the bank.`),
    ]);
    return this.view(await this.own(operatorId, pledgeId));
  }

  // ─── RELEASE ──────────────────────────────────────────────────────────────
  private async instruct(tx: Tx, pledge: { id: string; quantityTons: any }, quantity: Prisma.Decimal, isFinal: boolean, userId: string, note?: string) {
    const r = await tx.loanStockRelease.create({ data: { releaseNumber: `TMP-${randomUUID()}`, pledgeId: pledge.id, quantityTons: quantity, isFinal, instructedById: userId, note: note?.trim() || null } });
    await tx.loanStockRelease.update({ where: { id: r.id }, data: { releaseNumber: formatDocumentNumber('LSR', r.releaseSeq, r.instructedAt) } });
    await tx.loanPledgeEvent.create({ data: { pledgeId: pledge.id, type: 'RELEASE_INSTRUCTED', tonsBefore: pledge.quantityTons, tonsAfter: pledge.quantityTons, actorId: userId, note: `${+quantity} tons${isFinal ? ', loan settled' : ''}` } });
  }

  /** Part of settlement: everything still pledged. An unconfirmed partial release is replaced by the final one. */
  async instructFinal(tx: Tx, applicationId: string, userId: string) {
    const p = await tx.loanPledge.findUniqueOrThrow({ where: { applicationId } });
    const { pledge } = await this.lock(tx, p);
    if (pledge.status !== 'PLEDGED') throw new ConflictException('There is no live pledge on this loan.');
    const waiting = await tx.loanStockRelease.findFirst({ where: { pledgeId: p.id, status: 'INSTRUCTED' } });
    const rest = waiting ? dec(pledge.quantityTons).sub(waiting.quantityTons) : dec(pledge.quantityTons);
    await this.instruct(tx, pledge, rest, true, userId);
  }

  /** The bank's choice, and only while the remaining goods still cover the loan at the lower of today's and the approved price. */
  async partialRelease(userId: string, loanId: string, dto: PartialReleaseDto) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK', roles: ['APPROVER', 'MANAGER'] });
    const loan = await this.prisma.loan.findUnique({ where: { id: loanId }, include: { application: { include: { receipt: true, pledge: true } } } });
    if (!loan || loan.institutionId !== m.institution.id) throw new NotFoundException('Loan not found');
    const app = loan.application;
    const t = app.approvedTerms as unknown as ApprovedTerms;
    const quantity = tons(dto.quantityTons);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "loans" WHERE "id" = ${loanId} FOR UPDATE`;
      const now = await tx.loan.findUniqueOrThrow({ where: { id: loanId } });
      if (now.status !== 'ACTIVE') throw new BadRequestException('Goods can only be partly released while the loan is active and not in default.');
      const { pledge } = await this.lock(tx, app.pledge!);
      if (await tx.loanStockRelease.count({ where: { pledgeId: pledge.id, status: 'INSTRUCTED' } })) throw new ConflictException('The warehouse has not confirmed the previous release yet.');
      const left = dec(pledge.quantityTons).sub(quantity);
      if (left.lte(0)) throw new BadRequestException(`${+pledge.quantityTons} tons are pledged. Settle the loan to release all of them.`);
      const price = await tx.commodityPrice.findUnique({ where: { commodity: normaliseCommodity(app.receipt.commodity) } });
      const perTon = price ? Prisma.Decimal.min(dec(price.pricePerTon), dec(t.pricePerTon)) : dec(t.pricePerTon);
      const covers = eligibleAmount(collateralValue(left, perTon), t.financingPct, Number.MAX_SAFE_INTEGER);
      const owed = balances(await tx.loanLedgerEntry.findMany({ where: { loanId } })).total;
      if (covers.lt(owed)) throw new BadRequestException(`The remaining ${+left} tons would cover ${pkr(covers)}, but ${pkr(owed)} is outstanding.`);
      await this.instruct(tx, pledge, quantity, false, userId, dto.note);
      await this.applications.event(tx, app.id, 'PARTIAL_RELEASE_INSTRUCTED', 'BANK', userId, dto.note, { quantityTons: +quantity });
    });
    await this.notifications.notifyMany([
      this.applications.toBorrower(app, 'The bank is releasing part of your goods', `${+quantity} tons, once the warehouse confirms.`), await this.applications.toWarehouse(app, 'Release part of the goods held for a loan', `The bank released ${+quantity} tons. Confirm the release`),
    ]);
    return { instructed: true };
  }

  /** The warehouse checked the bank's instruction: the goods become free. */
  async acknowledgeRelease(operatorId: string, pledgeId: string, releaseId: string) {
    const p = await this.own(operatorId, pledgeId);
    const done = await this.prisma.$transaction(async (tx) => {
      const { pledge } = await this.lock(tx, p);
      const r = await tx.loanStockRelease.findUnique({ where: { id: releaseId } });
      if (!r || r.pledgeId !== p.id) throw new NotFoundException('Release not found');
      if (r.status !== 'INSTRUCTED') throw new ConflictException('This release was already confirmed.');
      const left = dec(pledge.quantityTons).sub(r.quantityTons);
      if (left.lt(0)) throw new ConflictException('This release is for more than is pledged.');
      await this.stock.release(tx, 'loan_application', p.applicationId, operatorId);
      const free = left.isZero();
      const hold = free ? null : await this.stock.hold(tx, { receiptId: p.receiptId, kind: 'LOAN_PLEDGE', quantity: left, referenceType: 'loan_application', referenceId: p.applicationId, actorId: operatorId });
      await tx.loanStockRelease.update({ where: { id: r.id }, data: { status: 'ACKNOWLEDGED', acknowledgedAt: new Date(), acknowledgedById: operatorId } });
      await tx.loanPledge.update({ where: { id: p.id }, data: { quantityTons: left, ...(hold && { holdId: hold.id }), ...(free && { status: 'RELEASED', releasedAt: new Date() }) } });
      await tx.loanPledgeEvent.create({ data: { pledgeId: p.id, type: free ? 'RELEASED' : 'PARTIALLY_RELEASED', tonsBefore: pledge.quantityTons, tonsAfter: left, actorId: operatorId, note: r.releaseNumber } });
      if (free) await tx.warehouseReceipt.updateMany({ where: { id: p.receiptId, status: 'UNDER_LIEN' }, data: { status: 'ACTIVE' } });
      await this.applications.event(tx, p.applicationId, free ? 'GOODS_RELEASED' : 'GOODS_PARTLY_RELEASED', 'WAREHOUSE', operatorId, null, { quantityTons: +r.quantityTons, releaseNumber: r.releaseNumber });
      return { quantity: +r.quantityTons, free };
    });
    await this.notifications.notifyMany([
      this.applications.toBorrower(p.application, done.free ? 'Your goods are free' : 'Part of your goods is free', `${done.quantity} tons at ${p.warehouse.name} are no longer pledged.`),
      ...(await this.applications.toBank(p.application, 'Warehouse confirmed the release', `${p.application.applicationNumber}: ${done.quantity} tons`, 'loans')),
    ]);
    return this.view(await this.own(operatorId, pledgeId));
  }

  async pledgeForDispute(operatorId: string, pledgeId: string) {
    const p = await this.own(operatorId, pledgeId);
    if (!p.application.loan) throw new BadRequestException('You can report a problem once the borrower has accepted the loan. Contact AgriConnect if it is urgent.');
    return p;
  }

  // ─── WAREHOUSE RECORDS THAT BANKS ASK FOR ─────────────────────────────────
  async setEwrNumber(operatorId: string, receiptId: string, value: string) {
    const r = await this.prisma.warehouseReceipt.findUnique({ where: { id: receiptId }, include: { warehouse: { select: { userId: true } } } });
    if (!r || r.warehouse.userId !== operatorId) throw new NotFoundException('Receipt not found');
    await this.prisma.$transaction(async (tx) => {
      await this.stock.lock(tx, receiptId);
      if (await tx.loanPledge.count({ where: { receiptId, status: { not: 'RELEASED' } } })) throw new BadRequestException('This receipt is pledged for a loan, so its EWR number cannot change now.');
      await tx.warehouseReceipt.update({ where: { id: receiptId }, data: { externalEwrNumber: value.trim() || null } });
      await tx.auditLog.create({ data: { userId: operatorId, action: 'receipt_ewr_number_set', entityType: 'warehouse_receipt', entityId: receiptId, details: { from: r.externalEwrNumber, to: value.trim() || null } } });
    });
    return { externalEwrNumber: value.trim() || null };
  }

  async setAccreditation(adminId: string, warehouseId: string, dto: WarehouseAccreditationDto) {
    const w = await this.prisma.warehouseProfile.findUnique({ where: { id: warehouseId } });
    if (!w) throw new NotFoundException('Warehouse not found');
    const number = dto.accreditationNumber?.trim() || null;
    const expires = number && dto.accreditationExpiresAt ? new Date(dto.accreditationExpiresAt) : null;
    await this.prisma.$transaction([
      this.prisma.warehouseProfile.update({ where: { id: warehouseId }, data: { accreditationNumber: number, accreditationExpiresAt: expires } }),
      this.prisma.auditLog.create({ data: { userId: adminId, action: 'warehouse_accreditation_set', entityType: 'warehouse', entityId: warehouseId, details: { from: w.accreditationNumber, to: number, expires: expires?.toISOString() ?? null } } }),
    ]);
    return { accreditationNumber: number, accreditationExpiresAt: expires };
  }
  adminWarehouses() {
    return this.prisma.warehouseProfile.findMany({ select: { id: true, name: true, city: true, isVerified: true, accreditationNumber: true, accreditationExpiresAt: true }, orderBy: { name: 'asc' }, take: 500 });
  }
}
