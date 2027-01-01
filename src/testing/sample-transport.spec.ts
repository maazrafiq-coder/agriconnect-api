import { makeFakePrisma } from '../offers/__testing__/fake-prisma';
import { TransportService } from './testing.service';
import { TransportLifecycleService } from '../transport/transport-lifecycle.service';

// Lab improvements M4: a transport request can carry a test sample. Booked by whoever arranges the sample, once.
describe('sample transport', () => {
  const setup = (test: any = {}) => {
    const db: any = makeFakePrisma();
    for (const id of ['buyer', 'lab', 'seller', 'truck', 'truck2', 'stranger']) db.user.seed({ id });
    for (const id of ['truck', 'truck2']) db.transportProfile.seed({ id: `p-${id}`, userId: id, companyName: id, isActive: true });
    db.testingRequest.seed({ id: 't1', requestNumber: 'TST-2026-000001', requesterId: 'buyer', agencyId: 'lab', sellerId: 'seller', status: 'ASSIGNED', sampleArrangedBy: 'REQUESTER', sampleMethod: 'TRANSPORT', ...test });
    const notify = jest.fn().mockResolvedValue(undefined);
    return { db, notify, svc: new TransportService(db, { notify } as any), life: new TransportLifecycleService(db, { notify } as any) };
  };
  const dto = (extra: any = {}): any => ({ providerId: 'truck', testingRequestId: 't1', pickupLocation: 'Godown 4', pickupCity: 'Lahore', deliveryLocation: '12 Estate', deliveryCity: 'Lahore', ...extra });
  const told = (notify: jest.Mock) => notify.mock.calls.map(([n]) => n.userId).sort();

  it('the requester books it when they arrange the sample; the transporter and the laboratory are told', async () => {
    const { svc, notify } = setup();
    expect(await svc.createRequest('buyer', dto())).toMatchObject({ testingRequestId: 't1', providerId: 'truck', status: 'REQUESTED' });
    expect(told(notify)).toEqual(['lab', 'truck']);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ userId: 'lab', data: expect.objectContaining({ route: '/testing-portal', entityId: 't1' }) }));
  });

  it('the laboratory books it when it arranges the sample, and the requester cannot', async () => {
    const { svc, notify } = setup({ sampleArrangedBy: 'LAB' });
    await expect(svc.createRequest('buyer', dto())).rejects.toThrow(/laboratory arranges/);
    await expect(svc.createRequest('lab', dto())).resolves.toMatchObject({ requesterId: 'lab' });
    expect(told(notify)).toEqual(['buyer', 'truck']);
  });

  it('refuses everyone else, including the seller, without revealing the test', async () => {
    const { svc, db } = setup();
    for (const id of ['stranger', 'seller', 'truck']) await expect(svc.createRequest(id, dto())).rejects.toThrow('Test request not found');
    await expect(svc.createRequest('lab', dto())).rejects.toThrow(/requester arranges/);
    await expect(svc.createRequest('buyer', dto({ testingRequestId: 'ghost' }))).rejects.toThrow('Test request not found');
    expect(db.transportRequest.rows).toHaveLength(0);
  });

  it.each([
    ['self pick-up was chosen', { sampleMethod: 'SELF' }, /transport service/],
    ['nothing was recorded', { sampleArrangedBy: null, sampleMethod: null }, /transport service/],
    ['the quotation is not approved', { status: 'QUOTED' }, /approved/],
    ['the laboratory already has the sample', { status: 'SAMPLE_COLLECTED' }, /already/],
    ['the test is cancelled', { status: 'CANCELLED' }, /closed/],
  ])('refuses when %s', async (_n, test, msg) => {
    const { svc, db } = setup(test);
    await expect(svc.createRequest('buyer', dto())).rejects.toThrow(msg);
    expect(db.transportRequest.rows).toHaveLength(0);
  });

  it('needs a transporter and cannot also be an order shipment', async () => {
    const { svc } = setup();
    await expect(svc.createRequest('buyer', dto({ providerId: undefined }))).rejects.toThrow(/Choose a transporter/);
    await expect(svc.createRequest('buyer', dto({ orderId: 'o1' }))).rejects.toThrow(/order/);
  });

  it('allows one active booking; after cancelling, another can be made; a retry is a replay', async () => {
    const { svc, life } = setup();
    const a: any = await svc.createRequest('buyer', dto({ clientRequestId: 'k' }));
    expect(((await svc.createRequest('buyer', dto({ clientRequestId: 'k' }))) as any).id).toBe(a.id);
    await expect(svc.createRequest('buyer', dto())).rejects.toThrow(/already has a transport request/);
    await life.cancel(a.id, 'buyer');
    await expect(svc.createRequest('buyer', dto({ providerId: 'truck2' }))).resolves.toMatchObject({ providerId: 'truck2' });
  });

  it('cannot be sent to another transporter once the laboratory has the sample', async () => {
    const { svc, db } = setup();
    const a: any = await svc.createRequest('buyer', dto());
    await expect(svc.bookTransport('buyer', { requestId: a.id, providerId: 'truck2' })).resolves.toMatchObject({ providerId: 'truck2' });
    db.testingRequest.rows[0].status = 'SAMPLE_COLLECTED';
    await expect(svc.bookTransport('buyer', { requestId: a.id, providerId: 'truck' })).rejects.toThrow(/already/);
  });

  it('booking, pick-up and delivery reach the laboratory and seller without a price, and never move the test on', async () => {
    const { svc, life, notify, db } = setup();
    const a: any = await svc.createRequest('buyer', dto());
    const q: any = await life.propose(a.id, 'truck', 'PROVIDER', { price: 4321, paymentTerms: { type: 'COD' } } as any);
    notify.mockClear();
    await life.accept(a.id, 'buyer', { roundId: q.currentRound.id, acceptTerms: true });
    await life.updateTracking(a.id, 'truck', { status: 'PICKED_UP', driverName: 'Ali Khan', driverPhone: '+923001234567' } as any);
    await life.updateTracking(a.id, 'truck', { status: 'DELIVERED', receiverName: 'Lab desk' } as any);
    for (const id of ['lab', 'seller']) {
      const sent = notify.mock.calls.map(([n]) => n).filter((n) => n.userId === id);
      expect(sent).toHaveLength(3);
      expect(JSON.stringify(sent)).not.toMatch(/4,?321|Ali|92300/);
    }
    expect(db.testingRequest.rows[0].status).toBe('ASSIGNED');
  });
});
