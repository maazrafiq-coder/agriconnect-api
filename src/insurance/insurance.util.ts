// eInsurance rules that need no database. Dates are calendar days in Pakistan, stored as midnight UTC; both ends of a cover period count.
import { InsuranceCategory, InsurancePolicyStatus, Prisma } from '@prisma/client';
import { dateOnly, daysBetween, dec, Dec, money, pkr, todayPk } from '../loans/loan-math.util';

export { dateOnly, daysBetween, dec, money, pkr, todayPk };
export type { Dec };

export const RISKS: Record<InsuranceCategory, string[]> = {
  CROP: ['FLOOD', 'DROUGHT', 'EXCESS_RAIN', 'HAIL', 'FROST', 'WINDSTORM', 'DISEASE', 'PESTS', 'FIRE'],
  TRANSPORT: ['TRANSIT_DAMAGE', 'ACCIDENTAL_LOSS', 'THEFT', 'FIRE', 'VEHICLE_ACCIDENT', 'WATER_DAMAGE'],
  WAREHOUSE: ['FIRE', 'THEFT', 'FLOOD', 'NATURAL_DISASTER', 'STRUCTURAL_DAMAGE', 'PESTS'],
};
export const SEASONS = ['KHARIF', 'RABI', 'ZAID'];
/** From the application to the end of cover: while one of these exists the same goods may not be insured again. */
export const LIVE_POLICY: InsurancePolicyStatus[] = ['APPLIED', 'UNDERWRITING', 'PAYMENT_DUE', 'PAYMENT_REPORTED', 'AWAITING_POLICY', 'ACTIVE'];
export const words = (s: string) => s.toLowerCase().replace(/_/g, ' ');
export const day = (d: Date) => d.toISOString().slice(0, 10);
export const coverDays = (from: Date, to: Date) => daysBetween(from, to) + 1;
export const num = (v: any) => (v == null ? null : Number(v));

export interface Place { city: string; province: string | null }
export interface Wanted { category: InsuranceCategory; commodity: string; value: Dec | number; days: number; season?: string | null; places: Place[] }
export interface ProductRules { category: string; commodities: string[]; regions: string[]; seasons: string[]; minSumInsured: any; maxSumInsured: any; minDays: number; maxDays: number }
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Why a product cannot cover this, in words for the applicant; null when it can. */
export function mismatch(p: ProductRules, w: Wanted): string | null {
  if (p.category !== w.category) return 'is for a different type of insurance';
  if (p.commodities.length && !p.commodities.some((c) => same(c, w.commodity))) return `does not cover ${w.commodity}`;
  if (dec(w.value).lt(p.minSumInsured)) return `starts at a value of ${pkr(p.minSumInsured)}`;
  if (dec(w.value).gt(p.maxSumInsured)) return `covers a value of up to ${pkr(p.maxSumInsured)}`;
  if (w.days < p.minDays) return `needs at least ${p.minDays} days of cover`;
  if (w.days > p.maxDays) return `covers up to ${p.maxDays} days`;
  if (w.category === 'CROP' && p.seasons.length && !(w.season && p.seasons.includes(w.season))) return 'does not cover this season';
  // A city whose province we do not know is left for the insurer to judge.
  const outside = p.regions.length ? w.places.find((x) => x.province && !p.regions.some((r) => same(r, x.city) || same(r, x.province!))) : undefined;
  return outside ? `does not cover ${outside.city}` : null;
}

/** How far the declared value is from the reference value, as a percentage; null without a reference price. */
export function deviationPct(declared: any, reference: any): number | null {
  if (reference == null || dec(reference).lte(0)) return null;
  return +dec(declared).sub(reference).div(reference).mul(100).toDecimalPlaces(1);
}

export interface OtherCover { quantityTons: Dec | number; allowsOtherCover: boolean }
/** The same goods may be insured twice only when both insurers' products say so. `capacity` null = the subject can only be insured whole. */
export function isDuplicate(others: OtherCover[], wanted: Dec | number, capacity: Dec | number | null, allows: boolean) {
  if (!others.length || (allows && others.every((o) => o.allowsOtherCover))) return false;
  if (capacity == null) return true;
  return others.reduce((s, o) => s.add(o.quantityTons), dec(wanted)).gt(capacity);
}

/** Last day on which an incident can be claimed for. */
export const coverEnd = (p: { coverTo: Date; cancelEffectiveOn: Date | null }) => (p.cancelEffectiveOn && p.cancelEffectiveOn < p.coverTo ? p.cancelEffectiveOn : p.coverTo);

export const totalOf = (q: { premium: number; tax: number; insurerFee: number }) => money(dec(q.premium).add(q.tax).add(q.insurerFee));
export const json = (v: any) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
