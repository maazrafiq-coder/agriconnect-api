/** Sample arrangement on lab requests against a REAL Postgres (see test/transport.int-spec.ts for how to run). */
import { PrismaClient } from '@prisma/client';
import { TestingService, TransportService } from '../src/testing/testing.service';
import { TransportLifecycleService } from '../src/transport/transport-lifecycle.service';
import { buildServices, connect, describeDb, makeUser } from './helpers/integration';

describeDb('Sample arrangement (real database)', () => {
  let prisma: PrismaClient; let testing: TestingService;
  beforeAll(async () => { prisma = await connect(); testing = new TestingService(prisma as any, buildServices(prisma).notifications, {} as any); });
  afterAll(async () => { await prisma.$disconnect(); });

  it('stores the choice, shows it to the buyer and the lab, and books no transport', async () => {
    const [buyer, lab, truck] = [await makeUser(prisma, 'BUYER'), await makeUser(prisma, 'TESTING_AGENCY'), await makeUser(prisma, 'TRANSPORTER')];
    await prisma.testingAgencyProfile.create({ data: { userId: lab.id, name: 'IT Lab', city: 'Lahore', province: 'Punjab', services: ['Moisture'], basePrice: 1000, turnaroundHours: 48, sampleAddress: '12 Estate' } as any });
    await prisma.transportProfile.create({ data: { userId: truck.id, companyName: 'IT Movers', vehicleTypes: [], maxCapacityTons: 5, pricePerKm: 10 } as any });
    await testing.createRequest(buyer.id, { agencyId: lab.id, servicesRequested: ['Moisture'], sampleArrangedBy: 'REQUESTER', sampleMethod: 'TRANSPORT', sampleTransporterId: truck.id, sampleLocation: 'Godown 4' } as any);
    const [mine]: any[] = await testing.getMyRequests(buyer.id, 'requester');
    expect(mine).toMatchObject({ sampleArrangedBy: 'REQUESTER', sampleMethod: 'TRANSPORT', sampleTransporter: { companyName: 'IT Movers' }, agency: { sampleAddress: '12 Estate' } });
    const [theirs]: any[] = (await testing.getMyAgency(lab.id)).recentRequests;
    expect(theirs).toMatchObject({ sampleLocation: 'Godown 4', sampleTransporter: { companyName: 'IT Movers' } });
    expect(mine.parties).toEqual({ seller: null, laboratory: { name: 'IT Lab', profileId: lab.id }, transporter: { name: 'IT Movers', profileId: truck.id, preferred: true } });
    const transport = new TransportService(prisma as any, {} as any);
    expect(await testing.getAgencyProfile(lab.id)).toMatchObject({ name: 'IT Lab' });
    expect(await transport.getProviderProfile(truck.id)).not.toHaveProperty('licenseNumber');
    await prisma.user.updateMany({ where: { id: { in: [lab.id, truck.id] } }, data: { isActive: false } }); // suspended: no page, no link
    await expect(testing.getAgencyProfile(lab.id)).rejects.toThrow('Laboratory not found');
    await expect(transport.getProviderProfile(truck.id)).rejects.toThrow('Transporter not found');
    expect(((await testing.getMyRequests(buyer.id, 'requester')) as any[])[0].parties).toMatchObject({ laboratory: { profileId: null }, transporter: { profileId: null } });
    expect(await prisma.transportRequest.count({ where: { providerId: truck.id } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: truck.id } })).toBe(0);
  });

  it('one active sample booking per test, even with simultaneous requests; each side sees a safe summary', async () => {
    const [buyer, lab, truck] = [await makeUser(prisma, 'BUYER'), await makeUser(prisma, 'TESTING_AGENCY'), await makeUser(prisma, 'TRANSPORTER')];
    await prisma.testingAgencyProfile.create({ data: { userId: lab.id, name: 'IT Lab', city: 'Lahore', province: 'Punjab', services: ['Moisture'], basePrice: 1000, turnaroundHours: 48 } as any });
    await prisma.transportProfile.create({ data: { userId: truck.id, companyName: 'IT Movers', vehicleTypes: [], maxCapacityTons: 5, pricePerKm: 10 } as any });
    const t: any = await testing.createRequest(buyer.id, { agencyId: lab.id, servicesRequested: ['Moisture'], sampleArrangedBy: 'LAB', sampleMethod: 'TRANSPORT', sampleLocation: 'Godown 4' } as any);
    await prisma.testingRequest.update({ where: { id: t.id }, data: { status: 'ASSIGNED' } });
    const notes = buildServices(prisma).notifications;
    const transport = new TransportService(prisma as any, notes); const life = new TransportLifecycleService(prisma as any, notes);
    const dto: any = { providerId: truck.id, testingRequestId: t.id, pickupLocation: 'Godown 4', pickupCity: 'Lahore', deliveryLocation: '12 Estate', deliveryCity: 'Lahore' };
    const tries = await Promise.allSettled(Array.from({ length: 6 }, () => transport.createRequest(lab.id, { ...dto })));
    expect(tries.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const row: any = await prisma.transportRequest.findFirst({ where: { testingRequestId: t.id } });
    // the database refuses a second one by itself
    const { id: _i, requestSeq: _s, requestNumber: _n, ...copy } = row;
    await expect(prisma.transportRequest.create({ data: { ...copy, requestNumber: `DUP-${row.id}`, agreedCharges: undefined, paymentTermsSnapshot: undefined } })).rejects.toMatchObject({ code: 'P2002' });

    const [mine]: any[] = await testing.getMyRequests(buyer.id, 'requester');
    expect(mine.sampleTransport).toEqual({ id: row.id, requestNumber: row.requestNumber, status: 'ARRANGING', transporter: 'IT Movers' });
    expect(mine.transportRequests).toBeUndefined();
    const [job]: any[] = await life.listMine(truck.id, 'provider');
    expect(job.sampleTest).toEqual({ requestNumber: t.requestNumber, laboratory: 'IT Lab', product: null });
    expect(job.testingRequest).toBeUndefined();

    await life.decline(row.id, truck.id, 'No vehicle free');
    expect(((await testing.getMyAgency(lab.id)).recentRequests as any[])[0].sampleTransport).toMatchObject({ status: 'NEEDS_TRANSPORTER', transporter: null });
    await life.cancel(row.id, lab.id);
    expect(((await testing.getMyRequests(buyer.id, 'requester')) as any[])[0].sampleTransport).toBeNull();
    await expect(transport.createRequest(lab.id, { ...dto })).resolves.toMatchObject({ testingRequestId: t.id });
  });
});
