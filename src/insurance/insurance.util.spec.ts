import { coverDays, coverEnd, deviationPct, isDuplicate, mismatch, ProductRules, RISKS, totalOf } from './insurance.util';

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const product = (over: Partial<ProductRules> = {}): ProductRules => ({ category: 'WAREHOUSE', commodities: ['rice'], regions: ['Punjab'], seasons: [], minSumInsured: 10_000, maxSumInsured: 1_000_000, minDays: 10, maxDays: 90, ...over });
const wanted = (over: any = {}) => ({ category: 'WAREHOUSE', commodity: 'Rice', value: 500_000, days: 30, places: [{ city: 'Lahore', province: 'Punjab' }], ...over });

describe('what a product covers', () => {
  it('accepts goods inside every limit, whatever the letter case', () => expect(mismatch(product(), wanted({ commodity: 'RICE' }))).toBeNull());
  it.each([
    [{ category: 'CROP' }, /different type/], [{ commodity: 'Wheat' }, /does not cover Wheat/], [{ value: 9_999.99 }, /starts at/], [{ value: 1_000_000.01 }, /up to/], [{ days: 9 }, /at least 10/], [{ days: 91 }, /up to 90/],
    [{ places: [{ city: 'Karachi', province: 'Sindh' }] }, /does not cover Karachi/],
  ])('refuses %p', (over, why) => expect(mismatch(product(), wanted(over))).toMatch(why));
  it('checks both ends of a route', () => {
    const places = [{ city: 'Lahore', province: 'Punjab' }, { city: 'Karachi', province: 'Sindh' }];
    expect(mismatch(product(), wanted({ places }))).toMatch(/Karachi/);
    expect(mismatch(product({ regions: ['punjab', 'karachi'] }), wanted({ places }))).toBeNull();
  });
  it('leaves a city with an unknown province to the insurer', () => expect(mismatch(product(), wanted({ places: [{ city: 'Smallville', province: null }] }))).toBeNull());
  it('empty lists mean no restriction', () => expect(mismatch(product({ commodities: [], regions: [] }), wanted({ commodity: 'Maize', places: [{ city: 'Quetta', province: 'Balochistan' }] }))).toBeNull());
  it('checks the season of a crop', () => {
    const p = product({ category: 'CROP', seasons: ['RABI'] });
    expect(mismatch(p, wanted({ category: 'CROP', season: 'KHARIF' }))).toMatch(/season/);
    expect(mismatch(p, wanted({ category: 'CROP', season: 'RABI' }))).toBeNull();
  });
});

describe('insuring the same goods twice', () => {
  const other = (quantityTons: number, allowsOtherCover = false) => ({ quantityTons, allowsOtherCover });
  it('nothing else insured: fine', () => expect(isDuplicate([], 10, 10, false)).toBe(false));
  it('two halves of one lot are not a duplicate, but one kilo more is', () => {
    expect(isDuplicate([other(5)], 5, 10, false)).toBe(false);
    expect(isDuplicate([other(5)], 5.001, 10, false)).toBe(true);
  });
  it('a crop or an unweighed shipment can only be insured whole', () => expect(isDuplicate([other(1)], 1, null, false)).toBe(true));
  it('needs the permission of BOTH products', () => {
    expect(isDuplicate([other(10)], 10, 10, true)).toBe(true);
    expect(isDuplicate([other(10, true)], 10, 10, false)).toBe(true);
    expect(isDuplicate([other(10, true)], 10, 10, true)).toBe(false);
  });
});

describe('figures and dates', () => {
  it('counts both the first and the last day', () => expect(coverDays(d('2027-01-01'), d('2027-01-30'))).toBe(30));
  it('adds premium, tax and fees exactly', () => expect(totalOf({ premium: 0.1, tax: 0.2, insurerFee: 0 }).toString()).toBe('0.3'));
  it('compares the declared value with the reference price', () => {
    expect(deviationPct(150, 100)).toBe(50); expect(deviationPct(80, 100)).toBe(-20); expect(deviationPct(80, null)).toBeNull();
  });
  it('a cancelled policy covers incidents only until the day it was cancelled', () => {
    expect(coverEnd({ coverTo: d('2027-02-01'), cancelEffectiveOn: d('2027-01-10') })).toEqual(d('2027-01-10'));
    expect(coverEnd({ coverTo: d('2027-02-01'), cancelEffectiveOn: null })).toEqual(d('2027-02-01'));
  });
  it('lists the risks named in the brief', () => {
    expect(RISKS.CROP).toEqual(expect.arrayContaining(['FLOOD', 'DROUGHT', 'EXCESS_RAIN', 'HAIL', 'FROST', 'WINDSTORM', 'DISEASE', 'PESTS']));
    expect(RISKS.TRANSPORT).toEqual(expect.arrayContaining(['TRANSIT_DAMAGE', 'ACCIDENTAL_LOSS', 'THEFT', 'FIRE', 'VEHICLE_ACCIDENT']));
    expect(RISKS.WAREHOUSE).toEqual(expect.arrayContaining(['FIRE', 'THEFT', 'FLOOD', 'NATURAL_DISASTER', 'STRUCTURAL_DAMAGE']));
  });
});
