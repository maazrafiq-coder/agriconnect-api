// eLoan arithmetic. Pure functions, exact decimals, no database.
// The bank's own figures are final: the schedule here is a draft that the bank checks or replaces before disbursement.
import { BadRequestException } from '@nestjs/common';
import { Prisma, RepaymentType } from '@prisma/client';

export type Dec = Prisma.Decimal;
type Num = number | string | Dec;
export const dec = (n: Num) => new Prisma.Decimal(n);
export const money = (n: Num) => dec(n).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
const ZERO = dec(0);
export const pkr = (n: Num) => `₨${Number(n).toLocaleString('en-PK', { maximumFractionDigits: 2 })}`;

// ─── DATES (calendar days, stored as midnight UTC) ───────────────────────────
export const dateOnly = (d: Date | string) => { const x = new Date(d); return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate())); };
/** Today's date in Pakistan. */
export const todayPk = (now = new Date()) => dateOnly(new Date(now.getTime() + 5 * 3600_000));
export const daysBetween = (a: Date, b: Date) => Math.round((+dateOnly(b) - +dateOnly(a)) / 86_400_000);
/** Same day N months later; 31 January + 1 month = the last day of February. */
export function addMonths(d: Date, n: number) {
  const s = dateOnly(d);
  const last = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + n, Math.min(s.getUTCDate(), last)));
}

// ─── ELIGIBILITY ─────────────────────────────────────────────────────────────
export function collateralValue(tons: Num, pricePerTon: Num) { return money(dec(tons).mul(dec(pricePerTon))); }
/** Rounded down, so an indicative figure is never above the bank's percentage. */
export function eligibleAmount(value: Num, financingPct: Num, maxAmount: Num) {
  return Prisma.Decimal.min(dec(value).mul(dec(financingPct)).div(100), dec(maxAmount)).toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN);
}

// ─── SCHEDULE ────────────────────────────────────────────────────────────────
export interface ScheduleRow { number: number; dueDate: Date; principal: Dec; markup: Dec; charges: Dec }
export interface ScheduleTerms { repaymentType: RepaymentType; instalmentEveryMonths?: number | null; annualRatePct: Num; upfrontCharges: Num }

/** BULLET: everything at maturity. INSTALMENTS: equal principal, markup on the reducing balance. CUSTOM: the bank enters the rows. */
export function draftSchedule(principal: Num, tenureMonths: number, start: Date, t: ScheduleTerms): ScheduleRow[] {
  const p = money(principal);
  const rate = dec(t.annualRatePct).div(100).div(12);
  const upfront = money(t.upfrontCharges);
  if (t.repaymentType === 'CUSTOM') return [];
  const every = t.repaymentType === 'BULLET' ? tenureMonths : t.instalmentEveryMonths || 1;
  const count = Math.ceil(tenureMonths / every);
  const each = p.div(count).toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN);
  let left = p;
  return Array.from({ length: count }, (_, i) => {
    const from = i * every;
    const to = Math.min((i + 1) * every, tenureMonths);
    const part = i === count - 1 ? left : each; // the last instalment absorbs the rounding
    const markup = money(left.mul(rate).mul(to - from));
    left = left.sub(part);
    return { number: i + 1, dueDate: addMonths(start, to), principal: part, markup, charges: i === 0 ? upfront : ZERO };
  });
}

/** Rows typed in by the bank: dates in order, no negatives, principal adds up exactly. */
export function checkSchedule(rows: { dueDate: string | Date; principal: Num; markup: Num; charges?: Num }[], principal: Num, start: Date): ScheduleRow[] {
  if (!rows?.length) throw new BadRequestException('Enter at least one repayment.');
  if (rows.length > 120) throw new BadRequestException('A schedule can have at most 120 repayments.');
  let prev = dateOnly(start);
  const out = rows.map((r, i) => {
    const dueDate = dateOnly(r.dueDate);
    if (isNaN(+dueDate) || dueDate <= prev) throw new BadRequestException(`Repayment ${i + 1}: the due date must be after the ${i ? 'previous repayment' : 'disbursement date'}.`);
    prev = dueDate;
    const row = { number: i + 1, dueDate, principal: money(r.principal), markup: money(r.markup), charges: money(r.charges ?? 0) };
    if ([row.principal, row.markup, row.charges].some((v) => v.lt(0))) throw new BadRequestException(`Repayment ${i + 1}: amounts cannot be negative.`);
    if (row.principal.add(row.markup).add(row.charges).lte(0)) throw new BadRequestException(`Repayment ${i + 1}: enter an amount.`);
    return row;
  });
  const total = out.reduce((t, r) => t.add(r.principal), ZERO);
  if (!total.eq(money(principal))) throw new BadRequestException(`The principal in the schedule adds up to ${pkr(total)}, but the loan is ${pkr(principal)}.`);
  return out;
}

// ─── BALANCES ────────────────────────────────────────────────────────────────
export interface Balances { principal: Dec; markup: Dec; charges: Dec; total: Dec }
export function balances(entries: { component: string; amount: Num }[]): Balances {
  const sum = (c: string) => entries.filter((e) => e.component === c).reduce((t, e) => t.add(dec(e.amount)), ZERO);
  const b = { principal: sum('PRINCIPAL'), markup: sum('MARKUP'), charges: sum('CHARGES') };
  return { ...b, total: b.principal.add(b.markup).add(b.charges) };
}

export interface RowState { number: number; dueDate: Date; principal: Dec; markup: Dec; charges: Dec; due: Dec; remaining: Dec; left: { principal: Dec; markup: Dec; charges: Dec } }
/** What is still unpaid on each repayment: money received covers the earliest repayment first. */
export function scheduleState(rows: ScheduleRow[], bal: Balances): RowState[] {
  const parts = ['principal', 'markup', 'charges'] as const;
  // unpaid of a component sits in the LATEST rows, so walk backwards from the outstanding balance
  const open = { principal: bal.principal, markup: bal.markup, charges: bal.charges };
  const states = [...rows].sort((a, b) => b.number - a.number).map((r) => {
    const left: any = {};
    for (const k of parts) {
      const v = Prisma.Decimal.max(Prisma.Decimal.min(dec(r[k]), open[k]), 0);
      left[k] = v;
      open[k] = open[k].sub(v);
    }
    const due = dec(r.principal).add(r.markup).add(r.charges);
    return { number: r.number, dueDate: r.dueDate, principal: dec(r.principal), markup: dec(r.markup), charges: dec(r.charges), due, left, remaining: left.principal.add(left.markup).add(left.charges) };
  });
  return states.reverse();
}

export interface Split { principal: Dec; markup: Dec; charges: Dec }
/** Suggested split of a payment: extra charges, then each repayment in turn (charges, markup, principal). */
export function allocate(amount: Num, rows: ScheduleRow[], bal: Balances): Split {
  let left = money(amount);
  if (left.gt(bal.total)) throw new BadRequestException(`This is more than the outstanding balance (${pkr(bal.total)}). Record only what is owed.`);
  const out: Split = { principal: ZERO, markup: ZERO, charges: ZERO };
  const take = (k: keyof Split, max: Dec) => { const v = Prisma.Decimal.min(left, max); if (v.gt(0)) { out[k] = out[k].add(v); left = left.sub(v); } };
  const state = scheduleState(rows, bal);
  take('charges', bal.charges.sub(state.reduce((t, r) => t.add(r.left.charges), ZERO)));
  for (const r of state) { take('charges', r.left.charges); take('markup', r.left.markup); take('principal', r.left.principal); }
  return out;
}

export function checkSplit(split: { principal: Num; markup: Num; charges: Num }, amount: Num, bal: Balances): Split {
  const s = { principal: money(split.principal), markup: money(split.markup), charges: money(split.charges) };
  if (Object.values(s).some((v) => v.lt(0))) throw new BadRequestException('Amounts cannot be negative.');
  if (!s.principal.add(s.markup).add(s.charges).eq(money(amount))) throw new BadRequestException('Principal, markup and charges must add up to the payment.');
  if (s.principal.gt(bal.principal) || s.markup.gt(bal.markup) || s.charges.gt(bal.charges)) throw new BadRequestException('The split is more than what is owed on principal, markup or charges.');
  return s;
}
