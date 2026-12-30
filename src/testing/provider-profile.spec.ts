import { NotFoundException } from '@nestjs/common';
import { makeFakePrisma } from '../offers/__testing__/fake-prisma';
import { TestingService, TransportService } from './testing.service';

// Lab improvements M5: public profile pages for laboratories and transporters, and who is involved in a buyer's test.
describe('public provider profiles', () => {
  const setup = () => {
    const db: any = makeFakePrisma();
    db.testingAgencyProfile.seed({ id: 'a1', userId: 'lab', name: 'Demo Lab', city: 'Lahore', province: 'Punjab', services: ['Moisture'], isActive: true });
    db.testingAgencyProfile.seed({ id: 'a2', userId: 'lab-off', name: 'Closed Lab', isActive: false });
    db.transportProfile.seed({ id: 'p1', userId: 'truck', companyName: 'Fast Movers', licenseNumber: 'SECRET-1', isActive: true });
    db.transportProfile.seed({ id: 'p2', userId: 'truck-off', companyName: 'Closed Movers', isActive: false });
    const n: any = { notify: jest.fn() };
    return { db, testing: new TestingService(db, n, {} as any), transport: new TransportService(db, n) };
  };

  it('opens an active laboratory or transporter', async () => {
    const { testing, transport } = setup();
    await expect(testing.getAgencyProfile('lab')).resolves.toMatchObject({ name: 'Demo Lab' });
    await expect(transport.getProviderProfile('truck')).resolves.toMatchObject({ companyName: 'Fast Movers' });
  });

  it('answers "not found" for delisted, unknown and other accounts', async () => {
    const { testing, transport } = setup();
    for (const id of ['lab-off', 'truck', 'ghost']) await expect(testing.getAgencyProfile(id)).rejects.toThrow(NotFoundException);
    for (const id of ['truck-off', 'lab', 'ghost']) await expect(transport.getProviderProfile(id)).rejects.toThrow(NotFoundException);
  });

  it('asks the database only for public fields and only for accounts that are not suspended', async () => {
    const { db, testing, transport } = setup();
    const a = jest.spyOn(db.testingAgencyProfile, 'findFirst'); const t = jest.spyOn(db.transportProfile, 'findFirst');
    await testing.getAgencyProfile('lab'); await transport.getProviderProfile('truck');
    for (const spy of [a, t]) {
      const { where, select } = spy.mock.calls[0][0] as any;
      expect(where).toMatchObject({ isActive: true, user: { isActive: true } });
      for (const k of ['licenseNumber', 'user', 'requests', '_count']) expect(select).not.toHaveProperty(k);
    }
  });
});

describe('parties on a buyer test request', () => {
  const setup = () => {
    const db: any = makeFakePrisma();
    db.user.seed({ id: 's1', isActive: true, profile: { fullName: 'Ali', businessName: 'Ali Farms' }, _count: { productsAsSeller: 1 } });
    db.user.seed({ id: 's2', isActive: true, profile: { fullName: 'Sara' }, _count: { productsAsSeller: 0 } });
    db.user.seed({ id: 'lab', isActive: true, testingAgencyProfile: { name: 'Demo Lab', isActive: true } });
    db.user.seed({ id: 'truck', isActive: true, transportProfile: { companyName: 'Fast Movers', isActive: true } });
    db.user.seed({ id: 'truck-off', isActive: false, transportProfile: { companyName: 'Suspended Movers', isActive: true } });
    db.product.seed({ id: 'p1', name: 'Super Kernel', category: 'rice' });
    const add = (r: any) => db.testingRequest.seed({ requesterId: 'buyer', agencyId: 'lab', agency: { name: 'Demo Lab' }, ...r });
    return { db, add, svc: new TestingService(db, { notify: jest.fn() } as any, {} as any) };
  };

  it('names seller, laboratory and transporter, with a profile only where one can be opened', async () => {
    const { svc, add } = setup();
    add({ id: 'r1', sellerId: 's1', sampleTransporter: { userId: 'truck', companyName: 'Fast Movers' } });
    add({ id: 'r2', sellerId: 's2', transportRequests: [{ id: 't', status: 'BOOKED', providerId: 'truck-off', provider: { companyName: 'Suspended Movers' } }], sampleTransporter: { userId: 'truck', companyName: 'Fast Movers' } });
    add({ id: 'r3' });
    const [a, b, c]: any[] = await svc.getMyRequests('buyer', 'requester');
    expect(a.parties).toEqual({ seller: { name: 'Ali Farms', profileId: 's1' }, laboratory: { name: 'Demo Lab', profileId: 'lab' }, transporter: { name: 'Fast Movers', profileId: 'truck', preferred: true } });
    expect(b.parties).toEqual({ seller: { name: 'Sara', profileId: null }, laboratory: { name: 'Demo Lab', profileId: 'lab' }, transporter: { name: 'Suspended Movers', profileId: null, preferred: false } });
    expect(c.parties).toMatchObject({ seller: null, transporter: null });
  });

  it('gives the product name when the request has no stored copy, and tells the laboratory nothing new', async () => {
    const { svc, add } = setup();
    add({ id: 'r1', sellerId: 's1', productId: 'p1', status: 'ASSIGNED' });
    expect(((await svc.getMyRequests('buyer', 'requester')) as any[])[0].productSnapshot).toEqual({ name: 'Super Kernel', category: 'rice' });
    expect(((await svc.getMyRequests('lab', 'agency')) as any[])[0]).not.toHaveProperty('parties');
  });
});
