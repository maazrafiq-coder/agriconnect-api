// Pure unit-conversion maths (Milestone 2A). No database, no hardcoded factors:
// every factor comes from the Unit table (administrator-controlled).
//
// Model: each convertible unit stores `factorToBase` = how many BASE units one
// of it equals (base = 1). Converting A -> B is therefore always
//     qtyB = qtyA * factor(A) / factor(B)
// which is consistent by construction (A->B->A returns the start) and cannot be
// circular, because there is only ever one hop through the base.

export interface ConvertibleUnit {
  name: string;
  dimension?: string | null;
  factorToBase?: unknown; // number | string | Prisma.Decimal | null
  isBase?: boolean;
}

export class UnitConversionError extends Error {}

export const FACTOR_MIN = 1e-6;
export const FACTOR_MAX = 1e9;

export function factorOf(u: ConvertibleUnit): number | null {
  if (u.factorToBase === null || u.factorToBase === undefined) return null;
  const n = Number(String(u.factorToBase));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function isConvertible(u: ConvertibleUnit | null | undefined): boolean {
  return !!u && !!u.dimension && factorOf(u) !== null;
}

/** Can a value in `from` be shown in `to`? (same dimension, both configured) */
export function canConvert(from: ConvertibleUnit, to: ConvertibleUnit): boolean {
  return isConvertible(from) && isConvertible(to) && from.dimension === to.dimension;
}

function assertConvertible(from: ConvertibleUnit, to: ConvertibleUnit) {
  if (!isConvertible(from)) throw new UnitConversionError(`"${from.name}" has no conversion configured`);
  if (!isConvertible(to)) throw new UnitConversionError(`"${to.name}" has no conversion configured`);
  if (from.dimension !== to.dimension) {
    throw new UnitConversionError(`Cannot convert ${from.name} (${from.dimension}) to ${to.name} (${to.dimension})`);
  }
}

/** Multiplier for QUANTITIES: qtyTo = qtyFrom * ratio. */
export function quantityRatio(from: ConvertibleUnit, to: ConvertibleUnit): number {
  assertConvertible(from, to);
  return factorOf(from)! / factorOf(to)!;
}

export function round(n: number, dp: number): number {
  const m = Math.pow(10, dp);
  return Math.round((n + Number.EPSILON) * m) / m;
}

export function convertQuantity(qty: number, from: ConvertibleUnit, to: ConvertibleUnit, dp = 4): number {
  return round(qty * quantityRatio(from, to), dp);
}

/** Price PER `from` unit expressed PER `to` unit (inverse of the quantity ratio). */
export function convertPricePerUnit(pricePerFrom: number, from: ConvertibleUnit, to: ConvertibleUnit, dp = 2): number {
  return round(pricePerFrom / quantityRatio(from, to), dp);
}

/** Validates a factor an administrator is about to store. Returns an error string or null. */
export function validateFactor(f: number): string | null {
  if (!Number.isFinite(f)) return 'Conversion factor must be a number';
  if (f <= 0) return 'Conversion factor must be greater than zero';
  if (f < FACTOR_MIN || f > FACTOR_MAX) return `Conversion factor must be between ${FACTOR_MIN} and ${FACTOR_MAX}`;
  return null;
}
