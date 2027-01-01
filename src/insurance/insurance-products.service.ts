// Insurance products. Every rate, limit and rule belongs to the insurer: nothing here has a default figure.
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InsuranceProduct, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normaliseCommodity } from '../settings/settings.service';
import { InsuranceConfigService } from './insurance-config.service';
import { InsuranceCoreService } from './insurance-core.service';
import { SaveInsuranceProductDto } from './insurance.dto';
import { json, num, RISKS } from './insurance.util';

/** Plain numbers for JSON; also the form copied onto a quotation as its fixed starting point. */
export const productView = (p: InsuranceProduct) => ({ ...p, minSumInsured: num(p.minSumInsured)!, maxSumInsured: num(p.maxSumInsured)!, indicativeRatePct: num(p.indicativeRatePct), minPremium: num(p.minPremium) });
export type ProductTerms = ReturnType<typeof productView>;

@Injectable()
export class InsuranceProductsService {
  constructor(private prisma: PrismaService, private config: InsuranceConfigService, private core: InsuranceCoreService) {}

  /** On offer today: published by an approved insurer whose licence is valid. */
  liveWhere(): Prisma.InsuranceProductWhereInput {
    return { status: 'ACTIVE', institution: { status: 'APPROVED', type: 'INSURER', licenceExpiresAt: { gt: new Date() } } };
  }

  async listPublic() {
    const info = await this.config.info();
    if (!info.enabled) return { ...info, products: [] };
    const rows = await this.prisma.insuranceProduct.findMany({
      where: this.liveWhere(), orderBy: [{ category: 'asc' }, { institution: { name: 'asc' } }, { name: 'asc' }], include: { institution: { select: { id: true, name: true, city: true, licenceNumber: true, licenceAuthority: true } } },
    });
    // Bank details for the premium are shown only to an applicant whose application was accepted.
    return { ...info, products: rows.map(({ createdById, paymentInstructions, ...p }: any) => productView(p)) };
  }

  async listMine(userId: string) {
    const m = await this.core.insurer(userId);
    const rows = await this.prisma.insuranceProduct.findMany({ where: { institutionId: m.institution.id }, orderBy: { createdAt: 'desc' }, include: { _count: { select: { quotes: true, policies: true } } } });
    return rows.map(productView);
  }

  private data(dto: SaveInsuranceProductDto, insurer: { offersConventional: boolean; offersIslamic: boolean }) {
    if (dto.structure === 'ISLAMIC' ? !insurer.offersIslamic : !insurer.offersConventional) throw new BadRequestException('Your company is not registered for this type of cover.');
    if (dto.minSumInsured > dto.maxSumInsured) throw new BadRequestException('The smallest insured value cannot be more than the largest.');
    if (dto.minDays > dto.maxDays) throw new BadRequestException('The shortest cover cannot be longer than the longest.');
    const clean = (l?: string[]) => [...new Set((l ?? []).map((x) => x.trim()).filter(Boolean))];
    const risks = clean(dto.risks);
    if (risks.some((r) => !RISKS[dto.category].includes(r))) throw new BadRequestException('One of these risks does not belong to this type of insurance.');
    if (!risks.length && !dto.otherRisks?.trim()) throw new BadRequestException('Choose at least one risk that is covered.');
    const crop = dto.category === 'CROP';
    // Every field is written, so clearing one in the form really clears it.
    return {
      category: dto.category, name: dto.name.trim(), description: dto.description?.trim() || null, structure: dto.structure, risks, otherRisks: dto.otherRisks?.trim() || null, coverage: dto.coverage.trim(), exclusions: dto.exclusions.trim(),
      commodities: [...new Set((dto.commodities ?? []).map(normaliseCommodity).filter(Boolean))], regions: clean(dto.regions), seasons: crop ? clean(dto.seasons) : [], minSumInsured: dto.minSumInsured, maxSumInsured: dto.maxSumInsured,
      minDays: dto.minDays, maxDays: dto.maxDays, indicativeRatePct: dto.indicativeRatePct ?? null, minPremium: dto.minPremium ?? null, deductible: dto.deductible.trim(), requiredDocuments: clean(dto.requiredDocuments),
      claimsProcess: dto.claimsProcess.trim(), claimNoticeDays: dto.claimNoticeDays ?? null, areaTrigger: crop ? dto.areaTrigger?.trim() || null : null, allowsOtherCover: !!dto.allowsOtherCover, paymentInstructions: dto.paymentInstructions.trim(),
    };
  }

  private async own(institutionId: string, id: string) {
    const p = await this.prisma.insuranceProduct.findUnique({ where: { id } });
    if (!p || p.institutionId !== institutionId) throw new NotFoundException('Product not found');
    return p;
  }

  async create(userId: string, dto: SaveInsuranceProductDto) {
    const m = await this.core.insurer(userId, { roles: ['MANAGER'], business: true });
    return productView(await this.prisma.$transaction(async (tx) => {
      const p = await tx.insuranceProduct.create({ data: { ...this.data(dto, m.institution), institutionId: m.institution.id, createdById: userId } });
      await tx.auditLog.create({ data: { userId, action: 'insurance_product_created', entityType: 'insurance_product', entityId: p.id, details: { name: p.name } } });
      return p;
    }));
  }

  /** Raises the version. Requests already sent keep the terms they were made under. */
  async update(userId: string, id: string, dto: SaveInsuranceProductDto) {
    const m = await this.core.insurer(userId, { roles: ['MANAGER'], business: true });
    const before = await this.own(m.institution.id, id);
    if (before.status === 'WITHDRAWN') throw new BadRequestException('A withdrawn product cannot be changed. Create a new one.');
    return productView(await this.prisma.$transaction(async (tx) => {
      const p = await tx.insuranceProduct.update({ where: { id }, data: { ...this.data(dto, m.institution), version: { increment: 1 } } });
      await tx.auditLog.create({ data: { userId, action: 'insurance_product_changed', entityType: 'insurance_product', entityId: id, details: json({ previous: productView(before), version: p.version }) } });
      return p;
    }));
  }

  async setStatus(userId: string, id: string, status: 'ACTIVE' | 'SUSPENDED' | 'WITHDRAWN') {
    // Taking a product off sale is always allowed; publishing is new business.
    const m = await this.core.insurer(userId, { roles: ['MANAGER'], business: status === 'ACTIVE' });
    const p = await this.own(m.institution.id, id);
    if (p.status === 'WITHDRAWN') throw new BadRequestException('This product has been withdrawn.');
    if (p.status === status) return productView(p);
    return productView(await this.prisma.$transaction(async (tx) => {
      const r = await tx.insuranceProduct.update({ where: { id }, data: { status, ...(status === 'ACTIVE' && { publishedAt: p.publishedAt ?? new Date() }) } });
      await tx.auditLog.create({ data: { userId, action: 'insurance_product_status', entityType: 'insurance_product', entityId: id, details: { from: p.status, to: status } } });
      return r;
    }));
  }
}
