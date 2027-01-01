import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { UnitsService } from './catalog.service';

// In-memory stand-in for the unit/product tables (just enough Prisma surface).
function makeFake(seed: any[], productUnits: string[] = []) {
  let n = 100;
  const units: any[] = seed.map((u, i) => ({ id: u.id ?? `u${i}`, categoryId: null, isActive: true, sortOrder: i, symbol: null, dimension: null, isBase: false, factorToBase: null, sellerSelectable: true, buyerSelectable: true, ...u }));
  const audit: any[] = [];
  const match = (u: any, w: any = {}): boolean => Object.entries(w).every(([k, v]: [string, any]) => {
    if (k === 'OR') return v.some((x: any) => match(u, x));
    if (v && typeof v === 'object' && 'not' in v) return v.not === null ? u[k] != null : u[k] !== v.not;
    if (v && typeof v === 'object' && 'equals' in v) return String(u[k]).toLowerCase() === String(v.equals).toLowerCase();
    return u[k] === v;
  });
  const unit = {
    // return copies, like Prisma does, so callers cannot mutate stored rows
    findUnique: async ({ where }: any) => { const u = units.find((x) => x.id === where.id); return u ? { ...u } : null; },
    findFirst: async ({ where }: any) => { const u = units.find((x) => match(x, where)); return u ? { ...u } : null; },
    findMany: async ({ where }: any = {}) => units.filter((u) => match(u, where)).map((u) => ({ ...u })),
    count: async ({ where }: any = {}) => units.filter((u) => match(u, where)).length,
    create: async ({ data }: any) => { const row = { id: `n${n++}`, categoryId: null, isActive: true, sortOrder: 0, symbol: null, dimension: null, isBase: false, factorToBase: null, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) }; units.push(row); return { ...row }; },
    update: async ({ where, data }: any) => { const u = units.find((x) => x.id === where.id)!; Object.assign(u, data); return { ...u }; },
    updateMany: async ({ where, data }: any) => { units.filter((u) => match(u, where)).forEach((u) => Object.assign(u, data)); return {}; },
  };
  const prisma: any = {
    unit,
    category: { findUnique: async ({ where }: any) => (where.slug === 'rice' ? { id: 'cat-rice' } : where.id === 'cat-rice' ? { id: 'cat-rice' } : null) },
    product: {
      count: async ({ where }: any) => productUnits.filter((x) => x === where.unit).length,
      groupBy: async () => Object.entries(productUnits.reduce((a: any, x) => ({ ...a, [x]: (a[x] || 0) + 1 }), {})).map(([u, c]) => ({ unit: u, _count: { _all: c } })),
    },
    auditLog: { create: async ({ data }: any) => { audit.push(data); } },
    $transaction: async (fn: any) => fn(prisma),
  };
  return { prisma, units, audit, by: (name: string) => units.find((u) => u.name === name)! };
}

const baseSeed = () => [
  { id: 'kg', name: 'Kg', dimension: 'WEIGHT', isBase: true, factorToBase: 1, symbol: 'kg' },
  { id: 'mnd', name: 'Maunds', dimension: 'WEIGHT', factorToBase: 40, symbol: 'md' },
  { id: 'ton', name: 'Tons', dimension: 'WEIGHT', factorToBase: 1000 },
  { id: 'bal', name: 'Bales' },
];

describe('UnitsService conversion admin (Milestone 2A)', () => {
  const svc = (f: any) => new UnitsService(f.prisma);

  describe('create', () => {
    it('defines a new unit by relationship: 1 Quintal = 100 x Kg -> factor 100', async () => {
      const f = makeFake(baseSeed());
      const r = await svc(f).create({ name: 'Quintal', relativeToUnitId: 'kg', relativeQuantity: 100 }, 'admin1');
      expect(r).toMatchObject({ dimension: 'WEIGHT', factorToBase: 100, isBase: false });
      expect(f.audit[0]).toMatchObject({ action: 'UNIT_CREATED', userId: 'admin1' });
    });

    it('relationship through a non-base unit resolves to the base: 1 Bag = 1.25 x Maund = 50', async () => {
      const f = makeFake(baseSeed());
      const r = await svc(f).create({ name: 'Big bag', relativeToUnitId: 'mnd', relativeQuantity: 1.25 });
      expect(r.factorToBase).toBe(50);
    });

    it('rejects bad factors, unknown dimension base, dimension mismatch, relation+factor, unconfigured relative', async () => {
      const f = makeFake(baseSeed());
      const s = svc(f);
      await expect(s.create({ name: 'A', dimension: 'WEIGHT', factorToBase: 0 })).rejects.toThrow(/greater than zero/);
      await expect(s.create({ name: 'B', dimension: 'WEIGHT', factorToBase: -2 })).rejects.toThrow(BadRequestException);
      await expect(s.create({ name: 'C', dimension: 'VOLUME', factorToBase: 2 })).rejects.toThrow(/no base unit yet/);
      await expect(s.create({ name: 'D', dimension: 'VOLUME', relativeToUnitId: 'kg', relativeQuantity: 2 })).rejects.toThrow(/is a WEIGHT unit/);
      await expect(s.create({ name: 'E', factorToBase: 5, relativeToUnitId: 'kg', relativeQuantity: 1 })).rejects.toThrow(/not both/);
      await expect(s.create({ name: 'F', relativeToUnitId: 'bal', relativeQuantity: 2 })).rejects.toThrow(/no conversion configured/);
      await expect(s.create({ name: 'G', dimension: 'WEIGHT' })).rejects.toThrow(/how many base units/);
    });

    it('creates a new dimension by creating its base first; a second base is refused', async () => {
      const f = makeFake(baseSeed());
      const s = svc(f);
      const litre = await s.create({ name: 'Litre', dimension: 'volume', isBase: true });
      expect(litre).toMatchObject({ dimension: 'VOLUME', isBase: true, factorToBase: 1 });
      await expect(s.create({ name: 'Gallon', dimension: 'VOLUME', isBase: true })).rejects.toThrow(ConflictException);
      await expect(s.create({ name: 'Ml', dimension: 'VOLUME', isBase: true, factorToBase: 2 })).rejects.toThrow(/equals 1/);
      expect((await s.create({ name: 'Millilitre', dimension: 'VOLUME', factorToBase: 0.001 })).factorToBase).toBe(0.001);
    });

    it('a unit with no conversion is allowed (not convertible) and duplicates are refused case-insensitively', async () => {
      const f = makeFake(baseSeed());
      const s = svc(f);
      expect(await s.create({ name: 'Crates' })).toMatchObject({ dimension: null, factorToBase: null });
      await expect(s.create({ name: 'crates' })).rejects.toThrow(ConflictException);
    });
  });

  describe('update', () => {
    it('edits the Maund factor (default 40 -> 37.3242) and audits before/after', async () => {
      const f = makeFake(baseSeed());
      const r = await svc(f).update('mnd', { factorToBase: 37.3242 }, 'admin1');
      expect(r.factorToBase).toBe(37.3242);
      expect(f.audit[0]).toMatchObject({ action: 'UNIT_UPDATED', details: { before: { factorToBase: 40 } } });
    });

    it('cannot define a unit in terms of itself (circular) or change the base unit factor', async () => {
      const f = makeFake(baseSeed());
      const s = svc(f);
      await expect(s.update('mnd', { relativeToUnitId: 'mnd', relativeQuantity: 2 })).rejects.toThrow(/itself/);
      await expect(s.update('kg', { factorToBase: 2 })).rejects.toThrow(/base unit/);
      await expect(s.update('mnd', { factorToBase: 0 })).rejects.toThrow(/greater than zero/);
    });

    it('relates an existing unit to another: 1 Bales = 170 Kg', async () => {
      const f = makeFake(baseSeed());
      const r = await svc(f).update('bal', { relativeToUnitId: 'kg', relativeQuantity: 170 });
      expect(r).toMatchObject({ dimension: 'WEIGHT', factorToBase: 170 });
    });

    it('blocks renaming a unit used by listings, allows it otherwise', async () => {
      const f = makeFake(baseSeed(), ['Maunds', 'Maunds']);
      const s = svc(f);
      await expect(s.update('mnd', { name: 'Mound' })).rejects.toThrow(/used by 2 listing/);
      expect((await s.update('ton', { name: 'Metric Ton' })).name).toBe('Metric Ton');
      await expect(s.update('bal', { name: 'kg' })).rejects.toThrow(ConflictException);
    });

    it('toggles seller / buyer availability independently', async () => {
      const f = makeFake(baseSeed());
      const s = svc(f);
      await s.update('ton', { buyerSelectable: false });
      expect(f.by('Tons')).toMatchObject({ buyerSelectable: false, sellerSelectable: true });
      expect((await s.findForBuyer()).map((u: any) => u.name)).toEqual(['Kg', 'Maunds']);
      await s.update('ton', { buyerSelectable: true, sellerSelectable: false });
      expect((await s.findActive()).map((u: any) => u.name)).not.toContain('Tons');
      expect((await s.findForBuyer()).map((u: any) => u.name)).toContain('Tons');
    });

    it('404 for an unknown unit', async () => {
      await expect(svc(makeFake(baseSeed())).update('nope', {})).rejects.toThrow(NotFoundException);
    });
  });

  describe('makeBase', () => {
    it('re-bases the dimension atomically and keeps every conversion unchanged', async () => {
      const f = makeFake(baseSeed());
      const s = svc(f);
      const before = await s.convert({ value: 10000, from: 'Kg', to: 'Maunds' } as any);
      const r = await s.makeBase('mnd', 'admin1');
      expect(r).toMatchObject({ isBase: true, factorToBase: 1 });
      expect(f.by('Kg')).toMatchObject({ isBase: false, factorToBase: 0.025 });
      expect(f.by('Tons').factorToBase).toBe(25);
      expect(f.units.filter((u) => u.dimension === 'WEIGHT' && u.isBase)).toHaveLength(1);
      const after = await s.convert({ value: 10000, from: 'Kg', to: 'Maunds' } as any);
      expect(after.result).toBe(before.result);
      expect(f.audit.find((a) => a.action === 'UNIT_BASE_CHANGED')).toMatchObject({ details: { from: 'Kg', to: 'Maunds' } });
    });

    it('refuses an unconfigured or inactive unit; no-op when already base', async () => {
      const f = makeFake(baseSeed());
      const s = svc(f);
      await expect(s.makeBase('bal')).rejects.toThrow(/conversion configured/);
      f.by('Tons').isActive = false;
      await expect(s.makeBase('ton')).rejects.toThrow(/Reactivate/);
      expect((await s.makeBase('kg')).isBase).toBe(true);
    });
  });

  describe('deactivate / reactivate', () => {
    it('refuses to deactivate a base unit others depend on; allows once re-based', async () => {
      const f = makeFake(baseSeed());
      const s = svc(f);
      await expect(s.deactivate('kg')).rejects.toThrow(/Make another unit the base/);
      await s.makeBase('mnd');
      expect((await s.deactivate('kg')).isActive).toBe(false);
      expect((await s.reactivate('kg')).isActive).toBe(true);
    });
  });

  describe('convert / convertListing (what the marketplace will use in M2B)', () => {
    it('converts via the public endpoint: 10,000 Kg -> 250 Maunds; names are case-insensitive', async () => {
      const r = await svc(makeFake(baseSeed())).convert({ value: 10000, from: 'KG', to: 'maunds' } as any);
      expect(r).toMatchObject({ result: 250, from: { name: 'Kg' }, to: { name: 'Maunds' } });
      expect(r.priceMultiplier).toBe(40); // price per Maund = price per Kg x 40
    });

    it('errors: unknown unit 404, unconvertible 400, inactive target 404', async () => {
      const f = makeFake(baseSeed());
      const s = svc(f);
      await expect(s.convert({ value: 1, from: 'Nope', to: 'Kg' } as any)).rejects.toThrow(NotFoundException);
      await expect(s.convert({ value: 1, from: 'Bales', to: 'Kg' } as any)).rejects.toThrow(BadRequestException);
      f.by('Tons').isActive = false;
      await expect(s.convert({ value: 1, from: 'Kg', to: 'Tons' } as any)).rejects.toThrow(NotFoundException);
    });

    it('a listing in a RETIRED unit still converts; the target must be buyer-selectable', async () => {
      const f = makeFake(baseSeed());
      const s = svc(f);
      f.by('Kg').isActive = false; // retired for new listings
      const r = await s.convertListing({ unit: 'Kg', quantity: 10000, price: 400, minOrder: 500 }, 'Maunds');
      expect(r).toEqual({ unit: 'Maunds', symbol: 'md', quantity: 250, minOrder: 12.5, price: 16000 });
      f.by('Maunds').buyerSelectable = false;
      expect(await s.convertListing({ unit: 'Kg', quantity: 1 }, 'Maunds')).toBeNull();
      expect(await s.convertListing({ unit: 'Bales', quantity: 1 }, 'Kg')).toBeNull();
    });
  });

  it('admin list includes how many listings use each unit', async () => {
    const list = await svc(makeFake(baseSeed(), ['Maunds', 'Maunds', 'Kg'])).adminFindAll();
    expect(list.find((u: any) => u.name === 'Maunds').productCount).toBe(2);
    expect(list.find((u: any) => u.name === 'Tons').productCount).toBe(0);
  });
});
