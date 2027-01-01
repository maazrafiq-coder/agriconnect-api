import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ProductsService } from './products.service';
import { PrismaService } from '../prisma/prisma.service';
import { StockService } from '../stock/stock.service';
import { stockStub } from '../stock/stock.testing';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { splitStageFilter, stageFromText, stagesMatchingSearch } from './stage.util';

// Milestone 7 — marketplace stage filter and search.
describe('stage helpers', () => {
  it('reads values and labels in any spelling', () => {
    expect(stageFromText('MILLED_WHITE')).toBe('MILLED_WHITE');
    expect(stageFromText('Milled white')).toBe('MILLED_WHITE');
    expect(stageFromText(' brown-rice ')).toBe('BROWN_RICE');
    expect(stageFromText('maize')).toBeNull();
  });
  it('splits a comma list into rice stages and other crops\' stage names, without duplicates', () => {
    expect(splitStageFilter('paddy, Paddy,PARBOILED')).toEqual({ rice: ['PADDY', 'PARBOILED'], names: [] });
    expect(splitStageFilter('paddy,Seed cotton, seed COTTON')).toEqual({ rice: ['PADDY'], names: ['Seed cotton'] });
  });
  it('matches stage names inside search text only from 3 letters', () => {
    expect(stagesMatchingSearch('padd')).toEqual(['PADDY']);
    expect(stagesMatchingSearch('white')).toEqual(['MILLED_WHITE', 'WHITE_RICE']);
    expect(stagesMatchingSearch('pa')).toEqual([]);
    expect(stagesMatchingSearch('basmati')).toEqual([]);
  });
});

describe('ProductsService stage filter and search (Milestone 7)', () => {
  let service: ProductsService;
  let prisma: any;
  beforeEach(async () => {
    prisma = {
      product: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0), groupBy: jest.fn().mockResolvedValue([]) },
      riceProductDetail: { groupBy: jest.fn().mockResolvedValue([{ stage: 'PADDY', _count: { _all: 3 } }, { stage: 'WHITE_RICE', _count: { _all: 1 } }]) },
      crop: { findMany: jest.fn().mockResolvedValue([]) },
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
  const whereOf = () => prisma.product.findMany.mock.calls[0][0].where;

  it('filters by several stages at once, by label or value', async () => {
    await service.findAll({ stage: 'Paddy,BROWN_RICE' } as any);
    expect(whereOf().AND).toContainEqual({ OR: [{ riceDetails: { stage: { in: ['PADDY', 'BROWN_RICE'] } } }] });
  });
  it('combines the stage with other rice filters in one riceDetails object', async () => {
    await service.findAll({ stage: 'paddy', variety: '1121', maxMoisture: 14 } as any);
    expect(whereOf().riceDetails).toMatchObject({ variety: { contains: '1121' }, moisturePct: { lte: 14 } });
    expect(whereOf().AND).toContainEqual({ OR: [{ riceDetails: { stage: { in: ['PADDY'] } } }] });
  });
  it('matches other crops by their catalogue stage name, together with rice stages', async () => {
    await service.findAll({ stage: 'Seed cotton,paddy' } as any);
    expect(whereOf().AND).toContainEqual({ OR: [
      { riceDetails: { stage: { in: ['PADDY'] } } },
      { stageName: { equals: 'Seed cotton', mode: 'insensitive' } },
    ] });
  });
  it('search also looks at the product stage', async () => {
    await service.findAll({ search: 'paddy' } as any);
    expect(whereOf().OR).toContainEqual({ riceDetails: { stage: { in: ['PADDY'] } } });
  });
  it('search that is not a stage name adds no rice-stage clause, but still looks at stageName', async () => {
    await service.findAll({ search: 'basmati' } as any);
    expect(whereOf().OR.some((c: any) => c.riceDetails?.stage)).toBe(false);
    expect(whereOf().OR).toContainEqual({ stageName: { contains: 'basmati', mode: 'insensitive' } });
  });
  it('lists every stage with its live listing count, scoped to a category when given', async () => {
    const out = await service.stageOptions('rice');
    expect(out.map((o) => o.value)).toEqual(['PADDY', 'BROWN_RICE', 'MILLED_WHITE', 'WHITE_RICE', 'PARBOILED']);
    expect(out.find((o) => o.value === 'PADDY')).toEqual({ value: 'PADDY', label: 'Paddy', count: 3 });
    expect(out.find((o) => o.value === 'BROWN_RICE')!.count).toBe(0);
    expect(prisma.riceProductDetail.groupBy.mock.calls[0][0].where).toEqual({ product: { status: 'ACTIVE', category: 'rice' } });
  });

  describe('other crops (catalogue stages)', () => {
    const cotton = { stages: [{ name: 'Seed cotton' }, { name: 'Lint' }, { name: 'Paddy' }] };
    it('offers the category\'s catalogue stages with counts and hides rice stages when it has no rice listings', async () => {
      prisma.riceProductDetail.groupBy.mockResolvedValue([]);
      prisma.crop.findMany.mockResolvedValue([cotton]);
      prisma.product.groupBy.mockResolvedValue([{ stageName: 'Seed cotton', _count: { _all: 2 } }]);
      const out = await service.stageOptions('cotton');
      expect(out).toEqual([{ value: 'Seed cotton', label: 'Seed cotton', count: 2 }, { value: 'Lint', label: 'Lint', count: 0 }]);
      expect(prisma.crop.findMany.mock.calls[0][0].where).toEqual({ isActive: true, categorySlug: 'cotton' });
    });
    it('without a category lists only other-crop stages that live listings actually use', async () => {
      prisma.crop.findMany.mockResolvedValue([cotton]);
      prisma.product.groupBy.mockResolvedValue([{ stageName: 'seed cotton', _count: { _all: 1 } }]);
      const out = await service.stageOptions();
      expect(out.map((o) => o.value)).toEqual(['PADDY', 'BROWN_RICE', 'MILLED_WHITE', 'WHITE_RICE', 'PARBOILED', 'Seed cotton']);
    });
  });

  describe('saving a stage on a listing', () => {
    const base = { category: 'cotton', unit: 'kg', name: 'x', quantity: 10, minOrderQty: 1, askingPrice: 5, locationCity: 'a', locationProvince: 'b' };
    beforeEach(() => {
      prisma.category = { findUnique: jest.fn().mockResolvedValue({ id: 'c', name: 'Cotton', isActive: true }) };
      prisma.unit = { findFirst: jest.fn().mockResolvedValue({ id: 'u' }) };
      prisma.product.create = jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'p1', ...data }));
      prisma.cropStage = { findMany: jest.fn().mockResolvedValue([{ name: 'Seed cotton' }, { name: 'Lint' }]) };
    });
    it('stores the catalogue\'s own spelling of a valid stage', async () => {
      await service.create('s1', { ...base, stageName: 'seed COTTON' } as any);
      expect(prisma.product.create.mock.calls[0][0].data.stageName).toBe('Seed cotton');
    });
    it('refuses a stage that is not in the catalogue, naming the valid ones', async () => {
      await expect(service.create('s1', { ...base, stageName: 'Ginned' } as any)).rejects.toThrow(/Seed cotton, Lint/);
    });
    it('refuses a stage for a category with no catalogue stages', async () => {
      prisma.cropStage.findMany.mockResolvedValue([]);
      await expect(service.create('s1', { ...base, stageName: 'Anything' } as any)).rejects.toThrow(BadRequestException);
    });
    it('stage is optional, and rice listings never use it', async () => {
      await service.create('s1', { ...base } as any);
      expect(prisma.product.create.mock.calls[0][0].data.stageName).toBeUndefined();
      await service.create('s1', { ...base, category: 'rice', riceDetails: { stage: 'PADDY', variety: '1121' }, stageName: 'Lint' } as any);
      expect(prisma.product.create.mock.calls[1][0].data.stageName).toBeUndefined();
    });
  });
});
