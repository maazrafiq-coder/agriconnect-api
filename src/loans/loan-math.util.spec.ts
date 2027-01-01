import { addMonths, allocate, balances, checkSchedule, checkSplit, dec, draftSchedule, eligibleAmount, scheduleState, todayPk } from './loan-math.util';

const start = new Date('2027-01-31');
const S = (rows: any[]) => rows.map((r) => [r.dueDate.toISOString().slice(0, 10), +r.principal, +r.markup, +r.charges]);
const opening = (rows: any[]) => rows.flatMap((r) => [{ component: 'PRINCIPAL', amount: r.principal }, { component: 'MARKUP', amount: r.markup }, { component: 'CHARGES', amount: r.charges }]);

describe('loan arithmetic', () => {
  it('eligible amount: bank percentage, capped, rounded down', () => {
    expect(+eligibleAmount(1_000_000, 65, 5_000_000)).toBe(650_000);
    expect(+eligibleAmount(1_000_000, 65, 400_000)).toBe(400_000);
    expect(+eligibleAmount('100.01', '33.33', 1000)).toBe(33.33);
  });
  it('month ends stay inside the month, and "today" is the date in Pakistan', () => {
    expect(addMonths(start, 1).toISOString()).toContain('2027-02-28');
    expect(addMonths(start, 12).toISOString()).toContain('2028-01-31');
    expect(todayPk(new Date('2027-03-01T20:00:00Z')).toISOString()).toContain('2027-03-02');
  });
  it('bullet: everything at maturity', () => {
    expect(S(draftSchedule(120000, 6, start, { repaymentType: 'BULLET', annualRatePct: 12, upfrontCharges: 500 }))).toEqual([['2027-07-31', 120000, 7200, 500]]);
  });
  it('instalments: principal adds up exactly, markup falls with the balance, uneven last period is shorter', () => {
    const rows = draftSchedule(100000, 7, start, { repaymentType: 'INSTALMENTS', instalmentEveryMonths: 3, annualRatePct: 12, upfrontCharges: 0 });
    expect(S(rows)).toEqual([['2027-04-30', 33333.33, 3000, 0], ['2027-07-31', 33333.33, 2000, 0], ['2027-08-31', 33333.34, 333.33, 0]]);
    expect(+rows.reduce((t, r) => t.add(r.principal), dec(0))).toBe(100000);
  });
  it.each([
    [[], /at least one/],
    [[{ dueDate: '2027-01-31', principal: 100, markup: 0 }], /after the disbursement/],
    [[{ dueDate: '2027-03-01', principal: 50, markup: 0 }, { dueDate: '2027-03-01', principal: 50, markup: 0 }], /after the previous/],
    [[{ dueDate: '2027-03-01', principal: 99, markup: 0 }], /adds up to/],
    [[{ dueDate: '2027-03-01', principal: 100, markup: -1 }], /negative/],
  ])('refuses a bad bank schedule %#', (rows: any, msg) => { expect(() => checkSchedule(rows, 100, start)).toThrow(msg); });

  describe('payments', () => {
    const rows = draftSchedule(1000, 2, start, { repaymentType: 'INSTALMENTS', instalmentEveryMonths: 1, annualRatePct: 12, upfrontCharges: 20 });
    const entries: any[] = opening(rows); // rows: 500+10+20, 500+5
    it('covers the earliest repayment first: charges, markup, principal', () => {
      const s = allocate(100, rows, balances(entries));
      expect([+s.charges, +s.markup, +s.principal]).toEqual([20, 10, 70]);
      const after = scheduleState(rows, balances([...entries, { component: 'CHARGES', amount: -20 }, { component: 'MARKUP', amount: -10 }, { component: 'PRINCIPAL', amount: -70 }]));
      expect(after.map((r) => +r.remaining)).toEqual([430, 505]);
    });
    it('a late charge added by the bank is paid before the schedule', () => {
      const s = allocate(50, rows, balances([...entries, { component: 'CHARGES', amount: 40 }]));
      expect([+s.charges, +s.markup, +s.principal]).toEqual([50, 0, 0]);
    });
    it('full payment clears everything; one paisa more is refused', () => {
      const s = allocate(1035, rows, balances(entries));
      expect([+s.charges, +s.markup, +s.principal]).toEqual([20, 15, 1000]);
      expect(() => allocate('1035.01', rows, balances(entries))).toThrow(/more than the outstanding/);
    });
    it('a split typed by the bank must add up and stay within each balance', () => {
      const b = balances(entries);
      expect(() => checkSplit({ principal: 50, markup: 10, charges: 0 }, 100, b)).toThrow(/add up/);
      expect(() => checkSplit({ principal: 0, markup: 100, charges: 0 }, 100, b)).toThrow(/more than what is owed/);
      expect(+checkSplit({ principal: 100, markup: 0, charges: 0 }, 100, b).principal).toBe(100);
    });
  });
});
