import { Test } from '@nestjs/testing';
import { OrderStatus } from '@prisma/client';
import { OrdersService } from './offers.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

// An order is shared by two parties. Neither may receive the other's identity or bank details, the buyer may
// never see the platform fee or the seller's net amount, and a transport price belongs to whoever booked it.
describe('Order responses - what each party may see', () => {
  const FEES = ['platformFeePct', 'platformFee', 'netSellerAmount'];
  const profile = (who: string) => ({
    fullName: `${who} Name`, businessName: `${who} Traders`, city: 'Lahore', province: 'Punjab',
    cnicNumber: `${who}-CNIC`, dateOfBirth: new Date(0), address: `${who} home`, addressGps: `${who}-gps`,
    ntnNumber: `${who}-NTN`, licenseNumber: `${who}-licence`, farmGps: `${who}-farm`,
    bankName: `${who}-bank`, bankAccountNo: `${who}-account`, iban: `${who}-IBAN`,
  });
  // Like the real database: a nested `select` returns only the fields it names.
  const pick = (row: any, select: any): any => Object.fromEntries(
    Object.keys(select).filter((k) => select[k]).map((k) => [k, select[k]?.select ? pick(row[k], select[k].select) : row[k]]),
  );
  const row = (over: any = {}) => ({
    id: 'o1', sellerId: 'seller-1', buyerId: 'buyer-1', status: OrderStatus.IN_TRANSIT, totalAmount: 1000, paymentTermsSnapshot: null,
    platformFeePct: 1.5, platformFee: 15, netSellerAmount: 985, testingRequests: [], storageBookings: [],
    seller: { kycStatus: 'APPROVED', profile: profile('seller') }, buyer: { kycStatus: 'APPROVED', profile: profile('buyer') },
    transportRequest: {
      id: 't1', requestNumber: 'TRQ-1', requesterId: 'buyer-1', status: 'BOOKED', pickupCity: 'Lahore', deliveryCity: 'Karachi',
      requiredDate: null, estimatedArrival: null, deliveredAt: null, quotedPrice: 777, agreedPrice: 777, agreedCharges: { base: 777 },
      driverName: 'Driver', driverPhone: 'driver-phone', contactPhone: 'contact-phone', provider: { companyName: 'Haulers' },
    },
    ...over,
  });
  let service: OrdersService;
  let current: any;

  beforeEach(async () => {
    current = row();
    const read = async (args: any = {}) => {
      const out = { ...current };
      for (const side of ['seller', 'buyer']) if (args.include?.[side]?.select) out[side] = pick(current[side], args.include[side].select);
      return out;
    };
    const prisma: any = {
      order: { findUnique: jest.fn(read), findMany: jest.fn(async (a: any) => [await read(a)]), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      orderStatusHistory: { create: jest.fn() },
    };
    prisma.$transaction = (fn: any) => fn(prisma);
    const mod = await Test.createTestingModule({
      providers: [OrdersService, { provide: PrismaService, useValue: prisma }, { provide: NotificationsService, useValue: { notify: jest.fn(), notifyMany: jest.fn() } }],
    }).compile();
    service = mod.get(OrdersService);
  });

  it.each(['seller-1', 'buyer-1'])('order details carry no identity, address or bank details (%s)', async (who) => {
    const r: any = await service.findOne('o1', who);
    expect(JSON.stringify(r)).not.toMatch(/CNIC|NTN|IBAN|-account|-bank|-licence|-gps|-farm| home|dateOfBirth/);
  });

  it('order details still name both parties and their city', async () => {
    const r: any = await service.findOne('o1', 'buyer-1');
    expect(r.seller).toMatchObject({ kycStatus: 'APPROVED', profile: { fullName: 'seller Name', businessName: 'seller Traders', city: 'Lahore' } });
    expect(r.buyer.profile.fullName).toBe('buyer Name');
  });

  it('the buyer never receives the platform fee or the seller net amount', async () => {
    const [listed]: any[] = await service.findAll('buyer-1', 'buyer');
    const responses: any[] = [await service.findOne('o1', 'buyer-1'), listed, await service.updateStatus('o1', 'buyer-1', OrderStatus.DELIVERED)];
    for (const r of responses) {
      expect(r.totalAmount).toBe(1000);
      for (const k of FEES) expect(r).not.toHaveProperty(k);
    }
  });

  it('the seller still receives their own settlement figures', async () => {
    const [listed]: any[] = await service.findAll('seller-1', 'seller');
    for (const r of [await service.findOne('o1', 'seller-1') as any, listed]) expect(r).toMatchObject({ platformFeePct: 1.5, platformFee: 15, netSellerAmount: 985 });
  });

  it('only the party who booked the transport sees its price and contacts', async () => {
    const booker: any = await service.findOne('o1', 'buyer-1');
    expect(booker.transportRequest).toMatchObject({ agreedPrice: 777, driverPhone: 'driver-phone' });
    const other: any = await service.findOne('o1', 'seller-1');
    expect(other.transportRequest).toMatchObject({ id: 't1', requestNumber: 'TRQ-1', status: 'BOOKED', deliveryCity: 'Karachi', provider: { companyName: 'Haulers' } });
    expect(JSON.stringify(other.transportRequest)).not.toMatch(/777|phone|Driver/);

    current = row({ transportRequest: { ...row().transportRequest, requesterId: 'seller-1' } });
    expect(JSON.stringify(((await service.findOne('o1', 'buyer-1')) as any).transportRequest)).not.toMatch(/777|phone|Driver/);
  });

  it('someone who is not a party is refused', async () => {
    await expect(service.findOne('o1', 'stranger')).rejects.toThrow('Access denied');
  });
});
