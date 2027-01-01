import { UnitIndex } from './unit-index';

const row = (o: any) => ({ isActive: true, buyerSelectable: true, categoryId: null, category: null, symbol: null, dimension: null, factorToBase: null, ...o });
const rows = () => [
  row({ id: 'kg', name: 'kg', dimension: 'WEIGHT', factorToBase: 1, isBase: true }),
  row({ id: 'mnd', name: 'Maunds', symbol: 'md', dimension: 'WEIGHT', factorToBase: '40.0000000000' }),
  row({ id: 'ton', name: 'Tons', dimension: 'WEIGHT', factorToBase: 1000 }),
  row({ id: 'bag', name: '40kg bags', categoryId: 'c-rice', category: { slug: 'rice' }, dimension: 'WEIGHT', factorToBase: 40 }),
  row({ id: 'bal', name: 'Bales', categoryId: 'c-cot', category: { slug: 'cotton' } }),
];
const idx = () => new UnitIndex(rows() as any);
// the brief's example listing
const listing = { unit: 'kg', category: 'rice', quantity: 10000, minOrderQty: 500, askingPrice: '400.00' };

describe('UnitIndex (Milestone 2B)', () => {
  it('converts the brief example to Maunds: 250 Maunds, Rs 16,000/Maund, min order 12.5', () => {
    const i = idx();
    expect(i.convert(listing, i.displayTarget('maunds')!)).toEqual({
      unit: 'Maunds', symbol: 'md', sameUnit: false, quantity: 250, minOrder: 12.5, price: 16000,
    });
  });

  it('flags a listing already in the display unit, and returns null when it cannot convert', () => {
    const i = idx();
    expect(i.convert(listing, i.displayTarget('kg')!)).toMatchObject({ sameUnit: true, quantity: 10000, price: 400 });
    expect(i.convert({ ...listing, unit: 'Bales', category: 'cotton' }, i.displayTarget('kg')!)).toBeNull();
    expect(i.convert({ ...listing, unit: 'Crates' }, i.displayTarget('kg')!)).toBeNull();
  });

  it('only offers buyer-selectable, active, convertible units as display targets', () => {
    const r = rows();
    r.find((x) => x.id === 'ton')!.buyerSelectable = false;
    r.find((x) => x.id === 'mnd')!.isActive = false;
    const i = new UnitIndex(r as any);
    expect(i.displayTarget('Tons')).toBeNull();
    expect(i.displayTarget('Maunds')).toBeNull();
    expect(i.displayTarget('Bales')).toBeNull(); // not convertible
    expect(i.displayTarget('KG')).not.toBeNull(); // case-insensitive
  });

  it('a retired unit on an old listing still resolves', () => {
    const r = rows();
    r.find((x) => x.id === 'kg')!.isActive = false;
    const i = new UnitIndex(r as any);
    expect(i.convert(listing, i.displayTarget('Maunds')!)?.quantity).toBe(250);
  });

  it('prefers the category-specific unit over a global one with the same name', () => {
    const r = [...rows(), row({ id: 'gbag', name: '40kg bags', dimension: 'WEIGHT', factorToBase: 50 })];
    const i = new UnitIndex(r as any);
    expect(i.resolve('40kg bags', 'rice')!.id).toBe('bag');
    expect(i.resolve('40kg bags', 'wheat')!.id).toBe('gbag');
  });

  it('priceIn ranks like with like: Rs 400/Kg is cheaper than Rs 16,500/Maund', () => {
    const i = idx();
    const t = i.displayTarget('Maunds')!;
    expect(i.priceIn(listing, t)).toBe(16000);
    expect(i.priceIn({ ...listing, unit: 'Maunds', askingPrice: 16500 }, t)).toBe(16500);
    expect(i.priceIn({ ...listing, unit: 'Bales' }, t)).toBeNull();
  });

  describe('filterClauses', () => {
    it('nothing to filter -> no clauses', () => {
      const i = idx();
      expect(i.filterClauses(i.displayTarget('Maunds')!, {})).toEqual([]);
    });

    it('scales each threshold into each listing unit (per Maund 15,000..17,000 => per Kg 375..425)', () => {
      const i = idx();
      const [{ OR }] = i.filterClauses(i.displayTarget('Maunds')!, { minPrice: 15000, maxPrice: 17000 });
      const kg = OR.find((b: any) => b.unit.equals === 'kg');
      expect(kg.askingPrice).toEqual({ gte: 375, lte: 425 });
      const ton = OR.find((b: any) => b.unit.equals === 'Tons');
      expect(ton.askingPrice).toEqual({ gte: 375000, lte: 425000 });
      const mnd = OR.find((b: any) => b.unit.equals === 'Maunds');
      expect(mnd.askingPrice).toEqual({ gte: 15000, lte: 17000 });
    });

    it('minimum quantity in Maunds: 100 Maunds needs >= 4,000 Kg or >= 4 Tons', () => {
      const i = idx();
      const [{ OR }] = i.filterClauses(i.displayTarget('Maunds')!, { minQty: 100 });
      expect(OR.find((b: any) => b.unit.equals === 'kg').quantity).toEqual({ gte: 4000 });
      expect(OR.find((b: any) => b.unit.equals === 'Tons').quantity).toEqual({ gte: 4 });
      expect(OR.find((b: any) => b.unit.equals === 'Maunds').quantity).toEqual({ gte: 100 });
    });

    it('category-specific units are scoped to their category; unconvertible units get no branch', () => {
      const i = idx();
      const [{ OR }] = i.filterClauses(i.displayTarget('kg')!, { minQty: 1 });
      expect(OR.find((b: any) => b.unit.equals === '40kg bags')).toMatchObject({ category: 'rice', quantity: { gte: 0.025 } });
      expect(OR.some((b: any) => b.unit.equals === 'Bales')).toBe(false);
    });

    it('a global unit does not claim listings of a same-named category unit', () => {
      const r = [...rows(), row({ id: 'gbag', name: '40kg bags', dimension: 'WEIGHT', factorToBase: 50 })];
      const i = new UnitIndex(r as any);
      const [{ OR }] = i.filterClauses(i.displayTarget('kg')!, { minQty: 1 });
      const global = OR.find((b: any) => b.unit.equals === '40kg bags' && b.category?.notIn);
      expect(global.category.notIn).toEqual(['rice']);
    });
  });
});
