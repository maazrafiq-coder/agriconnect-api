import { Test } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProductsService } from './products.service';
import { PrismaService } from '../prisma/prisma.service';
import { StockService } from '../stock/stock.service';
import { stockStub } from '../stock/stock.testing';
import { StorageService } from '../common/storage/storage.service';
import { NotificationsService } from '../notifications/notifications.service';

// Milestone 1 — listing photos: ownership, type/size/count limits, primary
// handling, and delete (with primary promotion + bucket cleanup).
describe('ProductsService media (Milestone 1)', () => {
  let service: ProductsService;
  let prisma: any;
  let storage: any;
  const img = (name = 'a.jpg', over: any = {}) => ({ filename: `products/${name}`, originalname: name, mimetype: 'image/jpeg', size: 1000, ...over });

  beforeEach(async () => {
    prisma = {
      product: { findUnique: jest.fn().mockResolvedValue({ id: 'p1', sellerId: 's1', status: 'ACTIVE' }) },
      productMedia: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn().mockImplementation(({ data }) => ({ id: 'm-' + data.sortOrder, ...data })),
        delete: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
      $transaction: jest.fn(async (arg: any) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg))),
    };
    storage = {
      isBucketKey: jest.fn((k: string) => !!k && k.includes('/')),
      deleteObject: jest.fn().mockResolvedValue(undefined),
      getPresignedUrl: jest.fn().mockResolvedValue('https://signed'),
    };
    const mod = await Test.createTestingModule({
      providers: [
        ProductsService,
        { provide: PrismaService, useValue: prisma }, { provide: StockService, useValue: stockStub() },
        { provide: StorageService, useValue: storage },
        { provide: NotificationsService, useValue: { notify: jest.fn(), notifyMany: jest.fn() } },
      ],
    }).compile();
    service = mod.get(ProductsService);
  });

  describe('addMedia', () => {
    it('404 / 403 and discards the uploaded objects', async () => {
      prisma.product.findUnique.mockResolvedValue(null);
      await expect(service.addMedia('p1', 's1', [img()], 'image')).rejects.toThrow(NotFoundException);
      prisma.product.findUnique.mockResolvedValue({ id: 'p1', sellerId: 'other', status: 'ACTIVE' });
      await expect(service.addMedia('p1', 's1', [img()], 'image')).rejects.toThrow(ForbiddenException);
      expect(storage.deleteObject).toHaveBeenCalledTimes(2);
    });

    it('rejects an unknown type and an empty upload', async () => {
      await expect(service.addMedia('p1', 's1', [img()], 'video')).rejects.toThrow(BadRequestException);
      await expect(service.addMedia('p1', 's1', [], 'image')).rejects.toThrow(/No files/);
    });

    it('rejects a PDF sent as a photo, and files over 5 MB', async () => {
      await expect(service.addMedia('p1', 's1', [img('x.pdf', { mimetype: 'application/pdf' })], 'image')).rejects.toThrow(/JPG, PNG or WebP/);
      await expect(service.addMedia('p1', 's1', [img('big.jpg', { size: 6 * 1024 * 1024 })], 'image')).rejects.toThrow(/5 MB/);
      expect(prisma.productMedia.create).not.toHaveBeenCalled();
      expect(storage.deleteObject).toHaveBeenCalled();
    });

    it('allows a PDF as a document', async () => {
      await service.addMedia('p1', 's1', [img('r.pdf', { mimetype: 'application/pdf' })], 'document');
      expect(prisma.productMedia.create.mock.calls[0][0].data).toMatchObject({ type: 'document', isPrimary: false });
    });

    it('enforces the 10-photo limit across existing + new', async () => {
      prisma.productMedia.findMany.mockResolvedValue(Array.from({ length: 9 }, (_, i) => ({ id: 'e' + i, isPrimary: i === 0, sortOrder: i })));
      await expect(service.addMedia('p1', 's1', [img('1.jpg'), img('2.jpg')], 'image')).rejects.toThrow(/at most 10/);
      const ok = await service.addMedia('p1', 's1', [img('1.jpg')], 'image');
      expect(ok).toHaveLength(1);
    });

    it('first photo becomes primary; later ones do not; order continues after the highest', async () => {
      const first = await service.addMedia('p1', 's1', [img('1.jpg'), img('2.jpg')], 'image');
      expect(first.map((m: any) => m.isPrimary)).toEqual([true, false]);
      prisma.productMedia.findMany.mockResolvedValue([{ id: 'e', isPrimary: true, sortOrder: 4 }]);
      const next = await service.addMedia('p1', 's1', [img('3.jpg')], 'image');
      expect(next[0]).toMatchObject({ isPrimary: false, sortOrder: 5 });
    });

    it('refuses to edit a removed listing', async () => {
      prisma.product.findUnique.mockResolvedValue({ id: 'p1', sellerId: 's1', status: 'REMOVED' });
      await expect(service.addMedia('p1', 's1', [img()], 'image')).rejects.toThrow(/removed/);
    });
  });

  describe('removeMedia', () => {
    const row = (over: any = {}) => ({ id: 'm1', productId: 'p1', type: 'image', isPrimary: false, s3Key: 'products/a.jpg', product: { sellerId: 's1', status: 'ACTIVE' }, ...over });

    it('404 / 403', async () => {
      prisma.productMedia.findUnique.mockResolvedValue(null);
      await expect(service.removeMedia('m1', 's1')).rejects.toThrow(NotFoundException);
      prisma.productMedia.findUnique.mockResolvedValue(row({ product: { sellerId: 'x', status: 'ACTIVE' } }));
      await expect(service.removeMedia('m1', 's1')).rejects.toThrow(ForbiddenException);
      expect(prisma.productMedia.delete).not.toHaveBeenCalled();
    });

    it('deletes the row and the bucket object; skips legacy bare filenames', async () => {
      prisma.productMedia.findUnique.mockResolvedValue(row());
      await service.removeMedia('m1', 's1');
      expect(storage.deleteObject).toHaveBeenCalledWith('products/a.jpg');
      storage.deleteObject.mockClear();
      prisma.productMedia.findUnique.mockResolvedValue(row({ s3Key: 'legacy.jpg' }));
      await service.removeMedia('m1', 's1');
      expect(storage.deleteObject).not.toHaveBeenCalled();
    });

    it('promotes the next image when the display picture is removed', async () => {
      prisma.productMedia.findUnique.mockResolvedValue(row({ isPrimary: true }));
      prisma.productMedia.findFirst.mockResolvedValue({ id: 'm2' });
      await service.removeMedia('m1', 's1');
      expect(prisma.productMedia.update).toHaveBeenCalledWith({ where: { id: 'm2' }, data: { isPrimary: true } });
    });

    it('does not promote anything when a non-primary photo is removed', async () => {
      prisma.productMedia.findUnique.mockResolvedValue(row());
      await service.removeMedia('m1', 's1');
      expect(prisma.productMedia.update).not.toHaveBeenCalled();
    });
  });
});
