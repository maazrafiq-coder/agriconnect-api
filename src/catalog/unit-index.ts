// Milestone 2B: lets the marketplace show and filter listings in the BUYER's
// preferred unit. Loads the (small) unit table once per request and does all
// maths through unit-conversion.util.ts, so factors always come from the
// administrator-controlled Unit rows - nothing is hardcoded here.
import { ConvertibleUnit, canConvert, convertPricePerUnit, convertQuantity, factorOf, isConvertible, round } from './unit-conversion.util';

export interface IndexedUnit extends ConvertibleUnit {
  id: string;
  symbol?: string | null;
  categoryId?: string | null;
  isActive: boolean;
  buyerSelectable: boolean;
  category?: { slug: string } | null;
}

export interface ListingLike {
  unit: string;
  category?: string | null;
  quantity?: unknown;
  minOrderQty?: unknown;
  askingPrice?: unknown;
}

export interface ConvertedValues {
  unit: string;
  symbol: string | null;
  sameUnit: boolean;
  quantity: number;
  minOrder: number;
  price: number;
}

const num = (v: unknown) => Number(String(v));

export class UnitIndex {
  constructor(readonly rows: IndexedUnit[]) {}

  static async load(prisma: any): Promise<UnitIndex> {
    const rows = await prisma.unit.findMany({ include: { category: { select: { slug: true } } } });
    return new UnitIndex(rows);
  }

  /** The unit a listing's free-text `unit` refers to: category-specific beats global. Inactive units still resolve. */
  resolve(name: string, categorySlug?: string | null): IndexedUnit | null {
    const n = String(name || '').trim().toLowerCase();
    const matches = this.rows.filter((r) => r.name.toLowerCase() === n);
    return (
      matches.find((r) => r.categoryId && categorySlug && r.category?.slug === categorySlug) ??
      matches.find((r) => !r.categoryId) ??
      null
    );
  }

  /** A unit the buyer may DISPLAY in: active, buyer-selectable, convertible. Global preferred. */
  displayTarget(name: string): IndexedUnit | null {
    const n = String(name || '').trim().toLowerCase();
    const ok = this.rows.filter((r) => r.name.toLowerCase() === n && r.isActive && r.buyerSelectable && isConvertible(r));
    return ok.find((r) => !r.categoryId) ?? ok[0] ?? null;
  }

  /** Listing values expressed in `target`, or null when the listing's unit can't be converted. */
  convert(p: ListingLike, target: IndexedUnit): ConvertedValues | null {
    const from = this.resolve(p.unit, p.category);
    if (!from || !canConvert(from, target)) return null;
    return {
      unit: target.name,
      symbol: target.symbol ?? null,
      sameUnit: from.id === target.id,
      quantity: convertQuantity(num(p.quantity), from, target),
      minOrder: convertQuantity(num(p.minOrderQty), from, target),
      price: convertPricePerUnit(num(p.askingPrice), from, target, 4),
    };
  }

  /** Quantity in metric tons, or null when the unit has no weight conversion. */
  toTons(quantity: number, unit: string, categorySlug?: string | null): number | null {
    const from = this.resolve(unit, categorySlug);
    const ton = this.rows.find((r) => !r.categoryId && ['tons', 'ton', 'tonnes', 'tonne', 'metric ton', 'metric tons'].includes(r.name.toLowerCase()));
    return from && ton && canConvert(from, ton) ? convertQuantity(quantity, from, ton) : null;
  }

  /** Price per `target` unit, used for sorting; null when not convertible. */
  priceIn(p: ListingLike, target: IndexedUnit): number | null {
    const from = this.resolve(p.unit, p.category);
    if (!from || !canConvert(from, target)) return null;
    return num(p.askingPrice) * (factorOf(target) as number) / (factorOf(from) as number);
  }

  /**
   * Prisma `where` fragment: listings whose price / available quantity, once
   * converted to `target`, fall inside the buyer's range. One OR branch per
   * convertible unit, with the thresholds scaled into that unit, so the
   * database does the filtering (and paging stays correct).
   * Listings whose unit can't be converted never match a numeric filter.
   */
  filterClauses(
    target: IndexedUnit,
    f: { minPrice?: number; maxPrice?: number; minQty?: number },
  ): any[] {
    const hasPrice = f.minPrice !== undefined || f.maxPrice !== undefined;
    if (!hasPrice && f.minQty === undefined) return [];
    const fd = factorOf(target) as number;
    const same = this.rows.filter((r) => r.dimension === target.dimension && factorOf(r) !== null);
    const branches = same.map((r) => {
      const fu = factorOf(r) as number;
      const scope: any = {};
      if (r.categoryId) {
        scope.category = r.category?.slug;
      } else {
        // a global row must not claim listings that belong to a same-named category-specific unit
        const shadowed = same.filter((x) => x.categoryId && x.name.toLowerCase() === r.name.toLowerCase()).map((x) => x.category?.slug);
        if (shadowed.length) scope.category = { notIn: shadowed };
      }
      const branch: any = { unit: { equals: r.name, mode: 'insensitive' }, ...scope };
      if (hasPrice) {
        branch.askingPrice = {
          ...(f.minPrice !== undefined && { gte: round((f.minPrice * fu) / fd, 6) }),
          ...(f.maxPrice !== undefined && { lte: round((f.maxPrice * fu) / fd, 6) }),
        };
      }
      if (f.minQty !== undefined) branch.quantity = { gte: round((f.minQty * fd) / fu, 6) };
      return branch;
    });
    // no branches => nothing is convertible => nothing can match
    return [{ OR: branches.length ? branches : [{ id: '__none__' }] }];
  }
}
