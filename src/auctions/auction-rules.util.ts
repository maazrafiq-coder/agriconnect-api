// The auction arithmetic, free of any database access so every rule can be tested directly.
import { Prisma } from '@prisma/client';

type Dec = Prisma.Decimal;
const D = Prisma.Decimal;
export const dec = (v: Dec | number | string | null | undefined) => new D(v ?? 0);
export const money = (v: Dec | number | string) => new D(v).toDecimalPlaces(2, D.ROUND_HALF_UP);
export const qty = (v: Dec | number | string) => new D(v).toDecimalPlaces(3, D.ROUND_HALF_UP);

export interface StandingBid { id: string; participantId: string; seq: number; price: Dec; quantity: Dec; acceptsPartial: boolean }
export interface Allocation { bid: StandingBid; quantity: Dec }

/** Best first: highest price (or lowest for offers), and the earlier bid when prices are equal. */
export function rank<T extends { price: Dec; seq: number }>(bids: T[], type: 'SELLER' | 'PROCUREMENT'): T[] {
  return [...bids].sort((a, b) => (type === 'SELLER' ? dec(b.price).cmp(a.price) : dec(a.price).cmp(b.price)) || a.seq - b.seq);
}

/**
 * Who gets what in a seller auction. Bids below the reserve get nothing. A bid that does not fit into what is left is
 * filled in part only when the bidder agreed to that; otherwise it is passed over for the next one.
 */
export function allocate(bids: StandingBid[], lot: Dec, reserve?: Dec | null): Allocation[] {
  let left = dec(lot);
  const out: Allocation[] = [];
  for (const bid of rank(bids, 'SELLER')) {
    if (left.lte(0)) break;
    if (reserve && dec(bid.price).lt(reserve)) break;
    const wanted = dec(bid.quantity);
    if (wanted.lte(left)) { out.push({ bid, quantity: wanted }); left = left.sub(wanted); }
    else if (bid.acceptsPartial) { out.push({ bid, quantity: left }); left = new D(0); }
  }
  return out;
}

export interface PriceRules { type: 'SELLER' | 'PROCUREMENT'; openingPrice: Dec; increment: Dec; limitPrice?: Dec | null; quantity: Dec }

/**
 * The price the next bid has to reach.
 *   Seller auction: the opening price while some of the lot is still uncovered, then the lowest winning price plus the increment.
 *   Procurement: at most the buyer's ceiling.  In both, a participant's own next bid must improve on their last by the increment.
 * null = the published limit has been reached, so no better bid is possible.
 */
export function nextPrice(r: PriceRules, bids: StandingBid[], own?: StandingBid | null): Dec | null {
  if (r.type === 'PROCUREMENT') {
    const next = own ? D.min(dec(own.price).sub(r.increment), r.openingPrice) : dec(r.openingPrice);
    if (next.lte(0) || (r.limitPrice && next.lt(r.limitPrice))) {
      return r.limitPrice && own && dec(own.price).gt(r.limitPrice) ? dec(r.limitPrice) : null;
    }
    return next;
  }
  const won = allocate(bids, r.quantity);
  const covered = won.reduce((t, a) => t.add(a.quantity), new D(0)).gte(r.quantity);
  const floor = covered ? dec(won[won.length - 1].bid.price) : null;
  let next = floor ? floor.add(r.increment) : dec(r.openingPrice);
  let beat = floor;
  if (own && dec(own.price).add(r.increment).gt(next)) { next = dec(own.price).add(r.increment); beat = dec(own.price); }
  if (r.limitPrice && next.gt(r.limitPrice)) return beat && beat.lt(r.limitPrice) ? dec(r.limitPrice) : null;
  return next;
}

export interface ExtensionRules { closesAt: Date; extensionWindowSec: number; extensionSec: number; maxExtensions: number | null; extensionCount: number }

/** The new closing time when a valid bid arrives inside the final window, or null when nothing changes. */
export function extendedClose(r: ExtensionRules, now: Date): Date | null {
  if (r.extensionWindowSec <= 0 || r.extensionSec <= 0) return null;
  if (r.maxExtensions != null && r.extensionCount >= r.maxExtensions) return null;
  if (r.closesAt.getTime() - now.getTime() > r.extensionWindowSec * 1000) return null;
  return new Date(r.closesAt.getTime() + r.extensionSec * 1000);
}

// ─── QUALITY ────────────────────────────────────────────────────────────────
export interface ResultRow { metricId: string; name: string; unit?: string | null; valueType?: string | null; value: string; remark?: string | null }
export interface Tolerance { metricId: string; name: string; unit: string | null; valueType: string; direction: 'HIGHER' | 'LOWER' | 'EITHER' | 'SAME'; limit: number | null }
export interface Requirement { metricId: string; name: string; unit: string | null; min: number | null; max: number | null }
export interface ComparisonRow { metricId: string; name: string; unit: string | null; certified: string | null; found: string | null; allowed: string; status: 'WITHIN' | 'BEYOND' | 'NOT_MEASURED' }

const num = (v: unknown) => { const n = Number(String(v ?? '').trim()); return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null; };

/** Compares an inspection with the certificate, using only the tolerances published before the auction. */
export function compareQuality(certified: ResultRow[], found: ResultRow[], tolerances: Tolerance[]) {
  const rows: ComparisonRow[] = tolerances.map((t) => {
    const a = certified.find((r) => r.metricId === t.metricId)?.value ?? null;
    const b = found.find((r) => r.metricId === t.metricId)?.value ?? null;
    const unit = t.unit ? ` ${t.unit}` : '';
    const allowed = t.direction === 'SAME' ? 'Must match' : `Up to ${t.limit}${unit} ${t.direction === 'HIGHER' ? 'higher' : t.direction === 'LOWER' ? 'lower' : 'either way'}`;
    let status: ComparisonRow['status'] = 'NOT_MEASURED';
    if (a != null && b != null) {
      if (t.direction === 'SAME') status = a.trim().toLowerCase() === b.trim().toLowerCase() ? 'WITHIN' : 'BEYOND';
      else {
        const x = num(a), y = num(b);
        if (x != null && y != null) {
          const diff = new D(y).sub(x); // Decimal, so 12.3 - 12.0 is exactly 0.3
          const bad = (t.direction !== 'LOWER' && diff.gt(t.limit ?? 0)) || (t.direction !== 'HIGHER' && diff.neg().gt(t.limit ?? 0));
          status = bad ? 'BEYOND' : 'WITHIN';
        }
      }
    }
    return { metricId: t.metricId, name: t.name, unit: t.unit, certified: a, found: b, allowed, status };
  });
  return { rows, beyond: rows.some((r) => r.status === 'BEYOND') };
}

/** What stops a certificate from meeting a buyer's stated requirements. Empty = it qualifies. */
export function unmetRequirements(results: ResultRow[], requirements: Requirement[] | null | undefined): string[] {
  return (requirements ?? []).flatMap((q) => {
    const v = num(results.find((r) => r.metricId === q.metricId)?.value);
    const unit = q.unit ? ` ${q.unit}` : '';
    if (v == null) return [`${q.name} is not on the certificate`];
    if (q.min != null && v < q.min) return [`${q.name} is ${v}${unit}, below the minimum of ${q.min}${unit}`];
    if (q.max != null && v > q.max) return [`${q.name} is ${v}${unit}, above the maximum of ${q.max}${unit}`];
    return [];
  });
}
