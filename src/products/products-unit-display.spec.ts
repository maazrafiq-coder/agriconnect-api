import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ProductsService } from './products.service';
import { PrismaService } from '../prisma/prisma.service';
import { StockService } from '../stock/stock.service';
import { stockStub } from '../stock/stock.testing';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';

// Milestone 2B — marketplace in the buyer's preferred unit.
const unitRows = [
  { id: 'kg', name: 'kg', symbol: 'kg', dimension: 'WEIGHT', factorToBase: 1, isBase: true, isActive: true, buyerSelectable: true, categoryId: null, category: null },
  { id: 'mnd', name: 'Maunds', symbol: 'md', dimension: 'WEIGHT', factorToBase: 40, isActive: true, buyerSelectable: true, categoryId: null, category: null },
  { id: 'ton', name: 'Tons', symbol: 't', dimension: 'WEIGHT', factorToBase: 1000, isActive: true, buyerSelectable: true, categoryId: null, category: null },
  { id: 'bal', name: 'Bales', dimension: null, factorToBase: null, isActive: true, buyerSelectable: true, categoryId: null, category: null },
];
const p = (id: string, unit: string, askingPrice: number, quantity = 1000, createdAt = '2026-01-01') =>
  ({ id, unit, category: 'rice', askingPrice, quantity, minOrderQty: 100, createdAt, media: [] });

describe('ProductsService marketplace display unit (Milestone 2B)', () => {
  let service: ProductsService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      unit: { findMany: jest.fn().mockResolvedValue(unitRows) },
      product: {
        findMany: jest.fn().mockResolvedValue([p('a', 'kg', 400, 10000)]),
        count: jest.fn().mockResolvedValue(1),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
    };
    const mod = await Test.createTestingModule({
      providers: [
        ProductsService,
        { provide: PrismaService, useValue: prisma }, { provide: StockService, useValue: stockStub() },
        { provide: StorageService, useValue: { isBucketKey: () => false, getPresignedUrl: jest.fn() } },
        { provide: NotificationsService, useValue: { notify: jest.fn(), notifyMany: jest.fn() } },
      ],
    }).compile();
    service = mod.get(ProductsService);
  });

  it('without displayUnit nothing changes: raw price filter, no unit lookup, no converted field', async () => {
    const r = await service.findAll({ minPrice: 100, maxPrice: 500, page: 1, limit: 20 } as any);
    expect(prisma.unit.findMany).not.toHaveBeenCalled();
    expect(prisma.product.findMany.mock.calls[0][0].where.askingPrice).toEqual({ gte: 100, lte: 500 });
    expect(prisma.product.findMany.mock.calls[0][0].where.AND).toBeUndefined();
    expect(r.data[0]).not.toHaveProperty('converted');
    expect(r.meta).not.toHaveProperty('displayUnit');
  });

  it('attaches converted values per listing (the brief example)', async () => {
    const r = await service.findAll({ displayUnit: 'Maunds', page: 1, limit: 20 } as any);
    expect(r.data[0].converted).toEqual({ unit: 'Maunds', symbol: 'md', sameUnit: false, quantity: 250, minOrder: 2.5, price: 16000 });
    expect(r.data[0].unit).toBe('kg'); // seller's original is untouched
    expect(r.data[0].askingPrice).toBe(400);
    expect(r.meta.displayUnit).toBe('Maunds');
  });

  it('a listing that cannot convert still appears, with converted = null', async () => {
    prisma.product.findMany.mockResolvedValue([p('x', 'Bales', 5000)]);
    const r = await service.findAll({ displayUnit: 'Maunds', page: 1, limit: 20 } as any);
    expect(r.data).toHaveLength(1);
    expect(r.data[0].converted).toBeNull();
  });

  it('price and quantity filters become per-unit conditions in the database query and do not clobber search', async () => {
    await service.findAll({ displayUnit: 'Maunds', minPrice: 15000, maxPrice: 17000, minQty: 100, search: 'basmati', page: 1, limit: 20 } as any);
    const where = prisma.product.findMany.mock.calls[0][0].where;
    expect(where.OR).toBeDefined(); // the text search is intact
    expect(where.askingPrice).toBeUndefined();
    const branches = where.AND[0].OR;
    expect(branches.find((b: any) => b.unit.equals === 'kg')).toMatchObject({ askingPrice: { gte: 375, lte: 425 }, quantity: { gte: 4000 } });
    expect(branches.some((b: any) => b.unit.equals === 'Bales')).toBe(false);
  });

  it('rejects an unknown or unavailable display unit (400)', async () => {
    await expect(service.findAll({ displayUnit: 'Furlongs', page: 1, limit: 20 } as any)).rejects.toThrow(BadRequestException);
    await expect(service.findAll({ displayUnit: 'Bales', page: 1, limit: 20 } as any)).rejects.toThrow(/not available/);
  });

  describe('price sort in the display unit', () => {
    const rows = [p('maund-cheap', 'Maunds', 15000), p('kg-mid', 'kg', 400), p('ton-dear', 'Tons', 450000), p('bales', 'Bales', 1)];

    beforeEach(() => {
      // first call = ranking query (no include), second = page fetch
      prisma.product.findMany.mockImplementation(async (args: any) => {
        if (args.select) return rows;
        const ids = args.where.id.in as string[];
        return ids.map((id) => rows.find((r) => r.id === id));
      });
    });

    it('ascending ranks Rs 15,000/Maund < Rs 400/Kg (=16,000/Maund) < Rs 450,000/Ton (=18,000/Maund); unconvertible last', async () => {
      const r = await service.findAll({ displayUnit: 'Maunds', sortBy: 'price_asc', page: 1, limit: 20 } as any);
      expect(r.data.map((x: any) => x.id)).toEqual(['maund-cheap', 'kg-mid', 'ton-dear', 'bales']);
      expect(r.meta.total).toBe(4);
      expect(prisma.product.count).not.toHaveBeenCalled();
    });

    it('descending reverses the convertible ones and still puts unconvertible last', async () => {
      const r = await service.findAll({ displayUnit: 'Maunds', sortBy: 'price_desc', page: 1, limit: 20 } as any);
      expect(r.data.map((x: any) => x.id)).toEqual(['ton-dear', 'kg-mid', 'maund-cheap', 'bales']);
    });

    it('paginates the ranked list', async () => {
      const r = await service.findAll({ displayUnit: 'Maunds', sortBy: 'price_asc', page: 2, limit: 2 } as any);
      expect(r.data.map((x: any) => x.id)).toEqual(['ton-dear', 'bales']);
      expect(r.meta).toMatchObject({ total: 4, page: 2, totalPages: 2 });
    });
  });

  describe('findOne', () => {
    const detail = { ...p('a', 'kg', 400, 10000), sellerId: 's1', status: 'ACTIVE', media: [], seller: { id: 's1', ratingsReceived: [] } };
    beforeEach(() => { prisma.product.findUnique.mockResolvedValue(detail); prisma.product.update.mockResolvedValue({}); });

    it('adds converted for a valid unit, null for an unavailable one, and none requested -> null', async () => {
      expect((await service.findOne('a', undefined, 'Maunds')).converted).toMatchObject({ quantity: 250, price: 16000 });
      expect((await service.findOne('a', undefined, 'Furlongs')).converted).toBeNull();
      expect((await service.findOne('a')).converted).toBeNull();
    });
  });
});
