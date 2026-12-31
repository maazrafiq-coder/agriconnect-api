// Financing products. Every figure belongs to the bank: nothing here has a default rate, percentage or fee.
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { LoanProduct, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService, normaliseCommodity } from '../settings/settings.service';
import { InstitutionsService } from '../institutions/institutions.service';
import { SaveProductDto } from './loans.dto';

const num = (v: any) => (v == null ? null : Number(v));
/** Plain numbers for JSON; also the form that is copied onto an application as its fixed terms. */
export function productView(p: LoanProduct) {
  return {
    ...p, minAmount: num(p.minAmount)!, maxAmount: num(p.maxAmount)!, financingPct: num(p.financingPct)!, annualRatePct: num(p.annualRatePct)!,
    processingFeePct: num(p.processingFeePct)!, processingFeeFixed: num(p.processingFeeFixed)!, otherCharges: (p.otherCharges as any[] | null) ?? [],
  };
}
export type ProductTerms = ReturnType<typeof productView>;

@Injectable()
export class LoanProductsService {
  constructor(private prisma: PrismaService, private settings: SettingsService, private institutions: InstitutionsService) {}

  /** Products a borrower can apply for today: switched on, published, from an approved bank with a valid licence. */
  liveWhere(): Prisma.LoanProductWhereInput {
    return { status: 'ACTIVE', institution: { status: 'APPROVED', type: 'BANK', licenceExpiresAt: { gt: new Date() } } };
  }

  async listPublic() {
    if (!(await this.settings.getEloanEnabled())) return { enabled: false, products: [] };
    const rows = await this.prisma.loanProduct.findMany({
      where: this.liveWhere(), orderBy: [{ institution: { name: 'asc' } }, { name: 'asc' }], include: { institution: { select: { id: true, name: true, city: true } } },
    });
    return { enabled: true, products: rows.map(({ createdById, ...p }: any) => ({ ...productView(p), createdById: undefined })) };
  }

  async commodities() {
    const rows = await this.settings.listCommodityPrices();
    return rows.map((r: any) => ({ commodity: r.commodity, pricePerTon: Number(r.pricePerTon), updatedAt: r.updatedAt }));
  }

  async listMine(userId: string) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK' });
    const rows = await this.prisma.loanProduct.findMany({ where: { institutionId: m.institution.id }, orderBy: { createdAt: 'desc' }, include: { _count: { select: { applications: true } } } });
    return rows.map(productView);
  }

  private data(dto: SaveProductDto, bank: { offersConventional: boolean; offersIslamic: boolean }) {
    if (dto.minAmount > dto.maxAmount) throw new BadRequestException('The minimum amount cannot be more than the maximum.');
    if (dto.minTenureMonths > dto.maxTenureMonths) throw new BadRequestException('The shortest tenure cannot be longer than the longest.');
    if (dto.structure === 'ISLAMIC' ? !bank.offersIslamic : !bank.offersConventional) throw new BadRequestException('Your bank is not registered for this type of financing.');
    if (dto.structure === 'ISLAMIC' && !dto.islamicMode?.trim()) throw new BadRequestException('Enter the Islamic financing mode approved by your Shariah board.');
    if (dto.repaymentType === 'INSTALMENTS' && !dto.instalmentEveryMonths) throw new BadRequestException('Say how often instalments are due.');
    const clean = (l?: string[]) => [...new Set((l ?? []).map((x) => x.trim()).filter(Boolean))];
    const eligibleCommodities = [...new Set(dto.eligibleCommodities.map(normaliseCommodity).filter(Boolean))];
    if (!eligibleCommodities.length) throw new BadRequestException('Choose at least one commodity.');
    // Every field is written, so clearing one in the form really clears it.
    return {
      name: dto.name.trim(), description: dto.description?.trim() || null, structure: dto.structure, islamicMode: dto.structure === 'ISLAMIC' ? dto.islamicMode!.trim() : null,
      eligibleRoles: clean(dto.eligibleRoles), eligibleCommodities, minAmount: dto.minAmount, maxAmount: dto.maxAmount, financingPct: dto.financingPct,
      minTenureMonths: dto.minTenureMonths, maxTenureMonths: dto.maxTenureMonths, annualRatePct: dto.annualRatePct, repaymentType: dto.repaymentType,
      instalmentEveryMonths: dto.repaymentType === 'INSTALMENTS' ? dto.instalmentEveryMonths! : null, processingFeePct: dto.processingFeePct ?? 0, processingFeeFixed: dto.processingFeeFixed ?? 0,
      otherCharges: (dto.otherCharges ?? []).map((c) => ({ label: c.label.trim(), amount: c.amount })) as any, eligibilityCriteria: dto.eligibilityCriteria?.trim() || null,
      requiredDocuments: clean(dto.requiredDocuments), earlySettlementTerms: dto.earlySettlementTerms?.trim() || null, lateChargeTerms: dto.lateChargeTerms?.trim() || null,
      insuranceRequired: !!dto.insuranceRequired, insuranceTerms: dto.insuranceTerms?.trim() || null, requiresVerifiedWarehouse: dto.requiresVerifiedWarehouse ?? true,
      requiresAccreditedWarehouse: !!dto.requiresAccreditedWarehouse, requiresEwr: !!dto.requiresEwr, maxPriceAgeDays: dto.maxPriceAgeDays ?? null,
    };
  }

  async create(userId: string, dto: SaveProductDto) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK', roles: ['MANAGER'], business: true });
    const row = await this.prisma.$transaction(async (tx) => {
      const p = await tx.loanProduct.create({ data: { ...this.data(dto, m.institution), institutionId: m.institution.id, createdById: userId } });
      await tx.auditLog.create({ data: { userId, action: 'loan_product_created', entityType: 'loan_product', entityId: p.id, details: { name: p.name } } });
      return p;
    });
    return productView(row);
  }

  private async own(institutionId: string, id: string) {
    const p = await this.prisma.loanProduct.findUnique({ where: { id } });
    if (!p || p.institutionId !== institutionId) throw new NotFoundException('Product not found');
    return p;
  }

  /** Changing a product raises its version. Applications already submitted keep the terms they were made under. */
  async update(userId: string, id: string, dto: SaveProductDto) {
    const m = await this.institutions.requireMember(userId, { type: 'BANK', roles: ['MANAGER'], business: true });
    const before = await this.own(m.institution.id, id);
    if (before.status === 'WITHDRAWN') throw new BadRequestException('A withdrawn product cannot be changed. Create a new one.');
    const row = await this.prisma.$transaction(async (tx) => {
      const p = await tx.loanProduct.update({ where: { id }, data: { ...this.data(dto, m.institution), version: { increment: 1 } } });
      await tx.auditLog.create({ data: { userId, action: 'loan_product_changed', entityType: 'loan_product', entityId: id, details: JSON.parse(JSON.stringify({ previous: productView(before), version: p.version })) } });
      return p;
    });
    return productView(row);
  }

  async setStatus(userId: string, id: string, status: 'ACTIVE' | 'SUSPENDED' | 'WITHDRAWN') {
    // Taking a product off sale is always allowed; publishing is new business.
    const m = await this.institutions.requireMember(userId, { type: 'BANK', roles: ['MANAGER'], business: status === 'ACTIVE' });
    const p = await this.own(m.institution.id, id);
    if (p.status === 'WITHDRAWN') throw new BadRequestException('This product has been withdrawn.');
    if (p.status === status) return productView(p);
    const row = await this.prisma.$transaction(async (tx) => {
      const r = await tx.loanProduct.update({ where: { id }, data: { status, ...(status === 'ACTIVE' && { publishedAt: p.publishedAt ?? new Date() }) } });
      await tx.auditLog.create({ data: { userId, action: 'loan_product_status', entityType: 'loan_product', entityId: id, details: { from: p.status, to: status } } });
      return r;
    });
    return productView(row);
  }
}
