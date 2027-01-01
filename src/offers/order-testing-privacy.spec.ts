import { Test } from '@nestjs/testing';
import { OrdersService } from './offers.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

// Milestone 3: the order detail is shared by buyer and seller. Laboratory pricing on the
// order's testing requests must be visible to the buyer only, never the seller.
describe('OrdersService.findOne — laboratory price privacy', () => {
  let service: OrdersService;
  const testing = [{
    id: 't1', requestNumber: 'TST-1', status: 'REQUESTED', sellerId: 'seller-1', servicesRequested: ['Moisture'],
    scheduledDate: null, sampleLocation: 'Godown', createdAt: new Date(), fee: 12345, paymentStatus: 'UNPAID', reportData: { x: 1 },
    agency: { name: 'Lab One', city: 'Lahore', user: { profile: { fullName: 'Owner Name' } } },
  }];
  const order = () => ({ id: 'o1', sellerId: 'seller-1', buyerId: 'buyer-1', totalAmount: 100, paymentTermsSnapshot: null, testingRequests: testing.map((t) => ({ ...t })),
    seller: { profile: { city: 'Lahore', addressGps: '31.5,74.3' } }, buyer: { profile: { city: 'Karachi', addressGps: '24.8,67.0' } } });

  beforeEach(async () => {
    const prisma: any = { order: { findUnique: jest.fn().mockImplementation(async ({ include }: any) => {
      // Like the real database: a `select` returns only the fields it names.
      const o: any = order();
      for (const side of ['seller', 'buyer']) {
        const fields = include[side].select.profile.select;
        if (fields) o[side].profile = Object.fromEntries(Object.entries(o[side].profile).filter(([k]) => fields[k]));
      }
      return o;
    }) } };
    const mod = await Test.createTestingModule({
      providers: [OrdersService, { provide: PrismaService, useValue: prisma }, { provide: NotificationsService, useValue: { notify: jest.fn(), notifyMany: jest.fn() } }],
    }).compile();
    service = mod.get(OrdersService);
  });

  it('seller gets an allow-listed testing view without fee, payment or report', async () => {
    const r: any = await service.findOne('o1', 'seller-1');
    expect(r.testingRequests).toHaveLength(1);
    const json = JSON.stringify(r.testingRequests);
    expect(json).not.toMatch(/fee|12345|paymentStatus|reportData|Owner Name/);
    expect(r.testingRequests[0]).toMatchObject({ requestNumber: 'TST-1', agency: { name: 'Lab One' } });
  });

  it('the map location of an address is not shared with the other party', async () => {
    for (const who of ['seller-1', 'buyer-1']) {
      const r: any = await service.findOne('o1', who);
      expect(JSON.stringify(r)).not.toContain('addressGps');
      expect(r.seller.profile.city).toBe('Lahore');
    }
  });

  it('buyer still sees the full request including the fee', async () => {
    const r: any = await service.findOne('o1', 'buyer-1');
    expect(r.testingRequests[0].fee).toBe(12345);
  });
});
