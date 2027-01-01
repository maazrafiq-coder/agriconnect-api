import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { IsString, IsOptional, IsInt, Min, MaxLength, Matches, IsBoolean, IsNumber } from 'class-validator';
import { Type } from 'class-transformer';
import { recordAudit } from '../common/utils/audit.util';
import {
  UnitConversionError, canConvert, convertQuantity, convertPricePerUnit, factorOf, isConvertible, quantityRatio, round, validateFactor,
} from './unit-conversion.util';

// ─── DTOs ─────────────────────────────────────────────────────────────────────
export class CreateCityDto {
  @IsString() name: string;
  @IsString() province: string;
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;
}

export class UpdateCityDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() province?: string;
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;
}

export class CreateUnitDto {
  @IsString() name: string;
  @IsOptional() @IsString() categoryId?: string; // omit = applies to all categories
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;

  // ── Milestone 2A ── all optional: a unit with no dimension is not convertible.
  @IsOptional() @IsString() @MaxLength(12) symbol?: string;
  /** e.g. WEIGHT. Units convert only within one dimension. */
  @IsOptional() @IsString() @Matches(/^[A-Za-z_]{2,20}$/, { message: 'dimension must be 2-20 letters, e.g. WEIGHT' }) dimension?: string;
  /** Make this the base unit of its dimension (only when the dimension has none yet). */
  @IsOptional() @IsBoolean() isBase?: boolean;
  /** Direct: how many BASE units one of this unit equals. */
  @IsOptional() @IsNumber() factorToBase?: number;
  /** Relationship form: "1 <this unit> = quantity x <relativeToUnitId>". */
  @IsOptional() @IsString() relativeToUnitId?: string;
  @IsOptional() @IsNumber() relativeQuantity?: number;
  @IsOptional() @IsBoolean() sellerSelectable?: boolean;
  @IsOptional() @IsBoolean() buyerSelectable?: boolean;
}

export class UpdateUnitDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;
  @IsOptional() @IsString() @MaxLength(12) symbol?: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z_]{2,20}$/, { message: 'dimension must be 2-20 letters, e.g. WEIGHT' }) dimension?: string;
  @IsOptional() @IsNumber() factorToBase?: number;
  @IsOptional() @IsString() relativeToUnitId?: string;
  @IsOptional() @IsNumber() relativeQuantity?: number;
  @IsOptional() @IsBoolean() sellerSelectable?: boolean;
  @IsOptional() @IsBoolean() buyerSelectable?: boolean;
}

export class ConvertQueryDto {
  @Type(() => Number) @IsNumber() value: number;
  @IsString() from: string;
  @IsString() to: string;
  @IsOptional() @IsString() category?: string;
}

// ─── CITIES ───────────────────────────────────────────────────────────────────
@Injectable()
export class CitiesService {
  constructor(private prisma: PrismaService) {}

  async findActive(province?: string) {
    return this.prisma.city.findMany({
      where: { isActive: true, ...(province && { province }) },
      orderBy: [{ province: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async adminFindAll() {
    return this.prisma.city.findMany({
      orderBy: [{ province: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async create(dto: CreateCityDto) {
    const existing = await this.prisma.city.findUnique({
      where: { name_province: { name: dto.name, province: dto.province } },
    });
    if (existing) throw new ConflictException(`"${dto.name}, ${dto.province}" already exists`);

    return this.prisma.city.create({
      data: { name: dto.name, province: dto.province, sortOrder: dto.sortOrder ?? 0 },
    });
  }

  async update(id: string, dto: UpdateCityDto) {
    const city = await this.prisma.city.findUnique({ where: { id } });
    if (!city) throw new NotFoundException('City not found');
    return this.prisma.city.update({
      where: { id },
      data: {
        ...(dto.name && { name: dto.name }),
        ...(dto.province && { province: dto.province }),
        ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
      },
    });
  }

  // Cities are only ever referenced by free-text match on Product.locationCity
  // (not a foreign key — sellers could theoretically have typed a city before
  // it existed in this list, or after it's deactivated). Deactivating here
  // only affects the dropdown going forward; it never touches existing listings.
  async deactivate(id: string) {
    const city = await this.prisma.city.findUnique({ where: { id } });
    if (!city) throw new NotFoundException('City not found');
    return this.prisma.city.update({ where: { id }, data: { isActive: false } });
  }

  async reactivate(id: string) {
    const city = await this.prisma.city.findUnique({ where: { id } });
    if (!city) throw new NotFoundException('City not found');
    return this.prisma.city.update({ where: { id }, data: { isActive: true } });
  }
}

// ─── UNITS ────────────────────────────────────────────────────────────────────
const UNIT_INCLUDE = { category: { select: { name: true, icon: true } } };

// Prisma Decimal -> number so clients never see "40.0000000000" strings.
const serializeUnit = (u: any) => (u ? { ...u, factorToBase: factorOf(u) } : u);

@Injectable()
export class UnitsService {
  constructor(private prisma: PrismaService) {}

  private async scopeWhere(categorySlug?: string) {
    if (!categorySlug) return { categoryId: null };
    const category = await this.prisma.category.findUnique({ where: { slug: categorySlug } });
    return { OR: [{ categoryId: null }, { categoryId: category?.id }] };
  }

  // Units a SELLER may pick on a new listing for a given category PLUS global
  // units. Powers "Rice shows bags/tons/maunds, Cotton shows bales/tons".
  async findActive(categorySlug?: string) {
    const rows = await this.prisma.unit.findMany({
      where: { isActive: true, sellerSelectable: true, ...(await this.scopeWhere(categorySlug)) },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return rows.map(serializeUnit);
  }

  // Units a BUYER may choose to view/search in: active, allowed for buyers and
  // actually convertible (a unit with no factor cannot be a display unit).
  async findForBuyer(categorySlug?: string) {
    const rows = await this.prisma.unit.findMany({
      where: {
        isActive: true, buyerSelectable: true, dimension: { not: null }, factorToBase: { not: null },
        ...(await this.scopeWhere(categorySlug)),
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return rows.map(serializeUnit);
  }

  async adminFindAll() {
    const [rows, counts] = await Promise.all([
      this.prisma.unit.findMany({ include: UNIT_INCLUDE, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.product.groupBy({ by: ['unit'], _count: { _all: true } }),
    ]);
    const used = new Map<string, number>(counts.map((c: any) => [String(c.unit).toLowerCase(), c._count._all]));
    return rows.map((u: any) => ({ ...serializeUnit(u), productCount: used.get(u.name.toLowerCase()) ?? 0 }));
  }

  // Finds the unit a listing's free-text `unit` refers to. Inactive units still
  // resolve (an old listing keeps working after its unit is retired).
  async resolve(name: string, categorySlug?: string) {
    const category = categorySlug ? await this.prisma.category.findUnique({ where: { slug: categorySlug } }) : null;
    const rows = await this.prisma.unit.findMany({
      where: {
        name: { equals: String(name || '').trim(), mode: 'insensitive' },
        OR: [{ categoryId: null }, ...(category ? [{ categoryId: category.id }] : [])],
      },
    });
    return rows.find((r: any) => r.categoryId && r.categoryId === category?.id) ?? rows.find((r: any) => !r.categoryId) ?? null;
  }

  // Public converter: GET /units/convert?value=10000&from=kg&to=Maunds
  async convert(q: ConvertQueryDto) {
    const [from, to] = await Promise.all([this.resolve(q.from, q.category), this.resolve(q.to, q.category)]);
    if (!from) throw new NotFoundException(`Unit "${q.from}" not found`);
    if (!to || !to.isActive) throw new NotFoundException(`Unit "${q.to}" not found`);
    try {
      return {
        value: q.value,
        from: { name: from.name, symbol: from.symbol },
        to: { name: to.name, symbol: to.symbol },
        result: convertQuantity(q.value, from, to),
        // price per `to` for a price of 1 per `from`, so callers can scale a rate
        priceMultiplier: round(1 / quantityRatio(from, to), 10),
      };
    } catch (e) {
      if (e instanceof UnitConversionError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /** Quantity/price of a listing in another unit; null when not convertible. */
  async convertListing(opts: { unit: string; category?: string; quantity?: number; price?: number; minOrder?: number }, toName: string) {
    const [from, to] = await Promise.all([this.resolve(opts.unit, opts.category), this.resolve(toName, opts.category)]);
    if (!from || !to || !to.isActive || !to.buyerSelectable || !canConvert(from, to)) return null;
    return {
      unit: to.name,
      symbol: to.symbol,
      quantity: opts.quantity != null ? convertQuantity(opts.quantity, from, to) : undefined,
      minOrder: opts.minOrder != null ? convertQuantity(opts.minOrder, from, to) : undefined,
      price: opts.price != null ? convertPricePerUnit(opts.price, from, to) : undefined,
    };
  }

  // ── admin validation ──────────────────────────────────────────────────────
  private async dimensionBase(dimension: string, excludeId?: string) {
    return this.prisma.unit.findFirst({ where: { dimension, isBase: true, ...(excludeId && { id: { not: excludeId } }) } });
  }

  /**
   * Turns what the administrator typed into the stored (dimension, factor).
   * Accepts either a direct factor ("1 Maund = 40 base units") or a relationship
   * ("1 Maund = 40 x Kg"), which is converted to the factor through the other
   * unit's own factor - so only one consistent number is ever stored.
   */
  private async resolveConversion(
    dto: { dimension?: string; factorToBase?: number; relativeToUnitId?: string; relativeQuantity?: number },
    current?: { id: string; name: string; dimension: string | null },
  ): Promise<{ dimension: string; factorToBase: number } | null> {
    const wantsFactor = dto.factorToBase !== undefined || dto.relativeToUnitId !== undefined;
    if (dto.factorToBase !== undefined && dto.relativeToUnitId !== undefined) {
      throw new BadRequestException('Give either a conversion factor or a relationship to another unit, not both');
    }
    if (!wantsFactor) {
      if (dto.dimension && dto.dimension.toUpperCase() !== current?.dimension) {
        throw new BadRequestException('Enter how many base units one of this unit equals');
      }
      return null;
    }

    let dimension = (dto.dimension ?? current?.dimension ?? undefined)?.toUpperCase();
    let factor: number;

    if (dto.relativeToUnitId !== undefined) {
      if (current && dto.relativeToUnitId === current.id) {
        throw new BadRequestException('A unit cannot be defined in terms of itself');
      }
      const rel = await this.prisma.unit.findUnique({ where: { id: dto.relativeToUnitId } });
      if (!rel) throw new BadRequestException('The unit you related this to was not found');
      if (!isConvertible(rel)) throw new BadRequestException(`"${rel.name}" has no conversion configured yet - configure it first`);
      if (dimension && dimension !== rel.dimension) {
        throw new BadRequestException(`"${rel.name}" is a ${rel.dimension} unit; this unit is ${dimension}`);
      }
      if (dto.relativeQuantity === undefined) throw new BadRequestException('Enter how many of the related unit this equals');
      const qErr = validateFactor(dto.relativeQuantity);
      if (qErr) throw new BadRequestException(qErr);
      dimension = rel.dimension as string;
      factor = dto.relativeQuantity * (factorOf(rel) as number);
    } else {
      factor = dto.factorToBase as number;
    }

    if (!dimension) throw new BadRequestException('Choose a dimension (for example WEIGHT) for this conversion');
    const err = validateFactor(factor);
    if (err) throw new BadRequestException(err);
    const base = await this.dimensionBase(dimension);
    if (!base) throw new BadRequestException(`${dimension} has no base unit yet - create or choose the base unit first`);
    return { dimension, factorToBase: round(factor, 10) };
  }

  private async assertNameFree(name: string, categoryId: string | null, excludeId?: string) {
    // Postgres treats every NULL as distinct, so the DB unique constraint would
    // silently allow duplicate GLOBAL units; check explicitly.
    const clash = await this.prisma.unit.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, categoryId, ...(excludeId && { id: { not: excludeId } }) },
    });
    if (clash) throw new ConflictException(`"${name}" already exists for this scope`);
  }

  async create(dto: CreateUnitDto, actorId?: string) {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Unit name is required');
    if (dto.categoryId) {
      const category = await this.prisma.category.findUnique({ where: { id: dto.categoryId } });
      if (!category) throw new BadRequestException('Category not found');
    }
    await this.assertNameFree(name, dto.categoryId ?? null);

    let conv: { dimension: string; factorToBase: number } | null = null;
    let isBase = false;
    if (dto.isBase) {
      if (!dto.dimension) throw new BadRequestException('A base unit needs a dimension (for example WEIGHT)');
      if (dto.factorToBase !== undefined && dto.factorToBase !== 1) throw new BadRequestException('A base unit always equals 1 of itself');
      if (dto.relativeToUnitId) throw new BadRequestException('A base unit cannot be defined relative to another unit');
      const dimension = dto.dimension.toUpperCase();
      const existing = await this.dimensionBase(dimension);
      if (existing) {
        throw new ConflictException(`${dimension} already has a base unit ("${existing.name}"). Use "Make base" on the unit you want instead`);
      }
      conv = { dimension, factorToBase: 1 };
      isBase = true;
    } else {
      conv = await this.resolveConversion(dto);
    }

    const created = await this.prisma.unit.create({
      data: {
        name, categoryId: dto.categoryId, sortOrder: dto.sortOrder ?? 0,
        symbol: dto.symbol?.trim() || undefined,
        sellerSelectable: dto.sellerSelectable ?? true,
        buyerSelectable: dto.buyerSelectable ?? true,
        isBase,
        ...(conv && { dimension: conv.dimension, factorToBase: conv.factorToBase }),
      },
      include: UNIT_INCLUDE,
    });
    await recordAudit(this.prisma, actorId, 'UNIT_CREATED', 'Unit', created.id, {
      name, dimension: conv?.dimension ?? null, factorToBase: conv?.factorToBase ?? null, isBase,
    });
    return serializeUnit(created);
  }

  async update(id: string, dto: UpdateUnitDto, actorId?: string) {
    const unit = await this.prisma.unit.findUnique({ where: { id } });
    if (!unit) throw new NotFoundException('Unit not found');

    const data: Record<string, any> = {};

    if (dto.name !== undefined && dto.name.trim() !== unit.name) {
      const name = dto.name.trim();
      if (!name) throw new BadRequestException('Unit name is required');
      // Listings store the unit NAME; renaming a unit in use would orphan them.
      const inUse = await this.prisma.product.count({ where: { unit: unit.name } });
      if (inUse > 0) {
        throw new ConflictException(`"${unit.name}" is used by ${inUse} listing(s) and cannot be renamed. Add a new unit and deactivate this one instead`);
      }
      await this.assertNameFree(name, unit.categoryId, id);
      data.name = name;
    }
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.symbol !== undefined) data.symbol = dto.symbol.trim() || null;
    if (dto.sellerSelectable !== undefined) data.sellerSelectable = dto.sellerSelectable;
    if (dto.buyerSelectable !== undefined) data.buyerSelectable = dto.buyerSelectable;

    const touchesConversion =
      dto.factorToBase !== undefined || dto.relativeToUnitId !== undefined ||
      (dto.dimension !== undefined && dto.dimension.toUpperCase() !== unit.dimension);
    if (touchesConversion) {
      if (unit.isBase) {
        throw new BadRequestException(`"${unit.name}" is the base unit of ${unit.dimension} and is fixed at 1. To change the base, use "Make base" on another unit`);
      }
      const conv = await this.resolveConversion(dto, unit);
      if (conv) { data.dimension = conv.dimension; data.factorToBase = conv.factorToBase; }
    }

    if (Object.keys(data).length === 0) return serializeUnit(await this.prisma.unit.findUnique({ where: { id }, include: UNIT_INCLUDE }));

    const updated = await this.prisma.unit.update({ where: { id }, data, include: UNIT_INCLUDE });
    await recordAudit(this.prisma, actorId, 'UNIT_UPDATED', 'Unit', id, {
      name: unit.name,
      before: { name: unit.name, dimension: unit.dimension, factorToBase: factorOf(unit), sellerSelectable: unit.sellerSelectable, buyerSelectable: unit.buyerSelectable },
      after: data,
    });
    return serializeUnit(updated);
  }

  // Switch the base unit of a dimension. Every factor in that dimension is
  // re-expressed against the new base inside ONE transaction, so conversions
  // between any two units are unchanged by the switch.
  async makeBase(id: string, actorId?: string) {
    const unit = await this.prisma.unit.findUnique({ where: { id } });
    if (!unit) throw new NotFoundException('Unit not found');
    if (!isConvertible(unit)) throw new BadRequestException('Only a unit with a conversion configured can become the base');
    if (unit.isBase) return serializeUnit(unit);
    if (!unit.isActive) throw new BadRequestException('Reactivate this unit before making it the base');
    const newFactor = factorOf(unit) as number;
    const dimension = unit.dimension as string;

    const updated = await this.prisma.$transaction(async (tx: any) => {
      const peers = await tx.unit.findMany({ where: { dimension } });
      const oldBase = peers.find((p: any) => p.isBase);
      // free the single base slot first (partial unique index)
      await tx.unit.updateMany({ where: { dimension, isBase: true }, data: { isBase: false } });
      for (const p of peers) {
        if (p.id === id) continue;
        const f = factorOf(p);
        if (f !== null) await tx.unit.update({ where: { id: p.id }, data: { factorToBase: round(f / newFactor, 10) } });
      }
      const result = await tx.unit.update({ where: { id }, data: { isBase: true, factorToBase: 1 }, include: UNIT_INCLUDE });
      return { result, oldBase: oldBase?.name ?? null };
    });
    await recordAudit(this.prisma, actorId, 'UNIT_BASE_CHANGED', 'Unit', id, { dimension, from: updated.oldBase, to: unit.name });
    return serializeUnit(updated.result);
  }

  async deactivate(id: string, actorId?: string) {
    const unit = await this.prisma.unit.findUnique({ where: { id } });
    if (!unit) throw new NotFoundException('Unit not found');
    if (unit.isBase) {
      const dependants = await this.prisma.unit.count({ where: { dimension: unit.dimension, isActive: true, id: { not: id } } });
      if (dependants > 0) {
        throw new ConflictException(`"${unit.name}" is the base unit of ${unit.dimension} and ${dependants} other active unit(s) depend on it. Make another unit the base first`);
      }
    }
    const result = await this.prisma.unit.update({ where: { id }, data: { isActive: false } });
    await recordAudit(this.prisma, actorId, 'UNIT_DEACTIVATED', 'Unit', id, { name: unit.name });
    return serializeUnit(result);
  }

  async reactivate(id: string, actorId?: string) {
    const unit = await this.prisma.unit.findUnique({ where: { id } });
    if (!unit) throw new NotFoundException('Unit not found');
    const result = await this.prisma.unit.update({ where: { id }, data: { isActive: true } });
    await recordAudit(this.prisma, actorId, 'UNIT_REACTIVATED', 'Unit', id, { name: unit.name });
    return serializeUnit(result);
  }
}
