import { Prisma } from '@prisma/client';
import { allocate, compareQuality, extendedClose, nextPrice, rank, StandingBid, unmetRequirements } from './auction-rules.util';

const D = (n: number) => new Prisma.Decimal(n);
const bid = (p: string, seq: number, price: number, quantity = 10, acceptsPartial = false): StandingBid => ({ id: `${p}${seq}`, participantId: p, seq, price: D(price), quantity: D(quantity), acceptsPartial });
const won = (b: StandingBid[], lot = 10, reserve?: number) => allocate(b, D(lot), reserve == null ? null : D(reserve)).map((w) => [w.bid.participantId, Number(w.quantity)]);

describe('choosing winners', () => {
  it('highest price first; the earlier bid when equal', () => {
    expect(won([bid('a', 1, 100), bid('b', 2, 110)])).toEqual([['b', 10]]);
    expect(won([bid('late', 5, 100), bid('early', 2, 100)])).toEqual([['early', 10]]);
    expect(rank([bid('a', 1, 90), bid('b', 2, 80)], 'PROCUREMENT')[0].participantId).toBe('b');
  });
  it('fills a divisible lot, skipping a bid that does not fit unless a part is accepted', () => {
    expect(won([bid('a', 1, 110, 6), bid('b', 2, 105, 6), bid('c', 3, 100, 4)])).toEqual([['a', 6], ['c', 4]]);
    expect(won([bid('a', 1, 110, 6), bid('b', 2, 105, 6, true), bid('c', 3, 100, 4)])).toEqual([['a', 6], ['b', 4]]);
  });
  it('gives nothing below the reserve, and everything at exactly the reserve', () => {
    expect(won([bid('a', 1, 99)], 10, 100)).toEqual([]);
    expect(won([bid('a', 1, 100)], 10, 100)).toEqual([['a', 10]]);
  });
});

describe('the next price', () => {
  const sale = (over: any = {}) => ({ type: 'SELLER' as const, openingPrice: D(100), increment: D(5), quantity: D(10), limitPrice: null, ...over });
  const n = (r: any, bids: StandingBid[], own?: StandingBid) => { const v = nextPrice(r, bids, own); return v && Number(v); };
  it('starts at the opening price, then rises by the increment', () => {
    expect(n(sale(), [])).toBe(100);
    expect(n(sale(), [bid('a', 1, 100)])).toBe(105);
  });
  it('stays at the opening price while part of the lot is uncovered, but nobody may repeat their own price', () => {
    const a = bid('a', 1, 120, 4);
    expect(n(sale(), [a])).toBe(100);
    expect(n(sale(), [a], a)).toBe(125);
    expect(n(sale(), [a, bid('b', 2, 110, 6)])).toBe(115); // covered: beat the lowest winner
  });
  it('allows a last step to the published maximum, then stops', () => {
    expect(n(sale({ limitPrice: D(107) }), [bid('a', 1, 105)])).toBe(107);
    expect(n(sale({ limitPrice: D(107) }), [bid('a', 1, 107)])).toBeNull();
  });
  it('procurement: any offer up to the ceiling, and each own offer must be lower', () => {
    const r = { type: 'PROCUREMENT' as const, openingPrice: D(100), increment: D(5), quantity: D(10), limitPrice: D(80) };
    const own = bid('a', 1, 90);
    expect(n(r, [bid('b', 1, 85)])).toBe(100);
    expect(n(r, [own], own)).toBe(85);
    expect(n(r, [], bid('a', 1, 83))).toBe(80);
    expect(n(r, [], bid('a', 1, 80))).toBeNull();
  });
});

describe('extending the closing time', () => {
  const closesAt = new Date('2027-01-01T10:00:00Z');
  const r = (over: any = {}) => ({ closesAt, extensionWindowSec: 300, extensionSec: 120, maxExtensions: 2, extensionCount: 0, ...over });
  const at = (s: number) => new Date(closesAt.getTime() - s * 1000);
  it('only inside the final window, only up to the limit, and never when switched off', () => {
    expect(extendedClose(r(), at(301))).toBeNull();
    expect(extendedClose(r(), at(300))?.toISOString()).toBe('2027-01-01T10:02:00.000Z');
    expect(extendedClose(r({ extensionCount: 2 }), at(1))).toBeNull();
    expect(extendedClose(r({ extensionCount: 50, maxExtensions: null }), at(1))).not.toBeNull();
    expect(extendedClose(r({ extensionWindowSec: 0, extensionSec: 0 }), at(1))).toBeNull();
  });
});

describe('comparing quality', () => {
  const row = (metricId: string, value: string) => ({ metricId, name: metricId, value });
  const limit = (metricId: string, direction: any, l: number | null) => ({ metricId, name: metricId, unit: '%', valueType: 'QUANTITATIVE', direction, limit: l });
  const cmp = (a: string, b: string, direction: any, l: number | null) => compareQuality([row('m', a)], [row('m', b)], [limit('m', direction, l)]).rows[0].status;
  it('uses exact decimals at the limit', () => {
    expect(cmp('12.0', '12.3', 'EITHER', 0.3)).toBe('WITHIN'); // 0.30000000000000071 in ordinary numbers
    expect(cmp('12.0', '12.31', 'EITHER', 0.3)).toBe('BEYOND');
  });
  it('respects the agreed direction', () => {
    expect(cmp('12', '9', 'HIGHER', 0.5)).toBe('WITHIN');
    expect(cmp('7.1', '6.5', 'LOWER', 0.5)).toBe('BEYOND');
    expect(cmp('Good', 'good ', 'SAME', null)).toBe('WITHIN');
    expect(cmp('Good', 'Poor', 'SAME', null)).toBe('BEYOND');
  });
  it('something not measured is shown, but is never counted against the seller', () => {
    expect(compareQuality([row('m', '12')], [], [limit('m', 'EITHER', 1)])).toMatchObject({ beyond: false, rows: [{ status: 'NOT_MEASURED' }] });
  });
  it('explains unmet buyer requirements', () => {
    expect(unmetRequirements([row('m', '14')], [{ metricId: 'm', name: 'Moisture', unit: '%', min: null, max: 13 }])).toEqual(['Moisture is 14 %, above the maximum of 13 %']);
    expect(unmetRequirements([], [{ metricId: 'm', name: 'Moisture', unit: '%', min: null, max: 13 }])).toEqual(['Moisture is not on the certificate']);
  });
});
