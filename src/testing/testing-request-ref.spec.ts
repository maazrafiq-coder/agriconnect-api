import { BadRequestException } from '@nestjs/common';
import { makeFakePrisma } from '../offers/__testing__/fake-prisma';
import { TestingService, TransportService } from './testing.service';

// Brief §2/§10: every lab request gets a TST- reference, creation is idempotent, the fee is server-side.
describe('lab request reference + idempotency', () => {
  const setup = () => {
    const db: any = makeFakePrisma();
    db.user.seed({ id: 'buyer' }); db.user.seed({ id: 'lab' });
    db.testingAgencyProfile.seed({ id: 'ag1', userId: 'lab', services: ['MOISTURE', 'PURITY'], basePrice: 1000 });
    const svc = new TestingService(db, { notify: jest.fn().mockResolvedValue(undefined) } as any, {} as any);
    return { db, svc };
  };

  it('issues TST-YYYY-NNNNNN; no formula fee any more (the lab quotes, Milestone 5)', async () => {
    const { svc } = setup();
    const r: any = await svc.createRequest('buyer', { agencyId: 'lab', servicesRequested: ['MOISTURE', 'PURITY'] } as any);
    expect(r.requestNumber).toMatch(/^TST-\d{4}-\d{6}$/);
    expect(Number(r.fee)).toBe(0);
    expect(r.requestedMetrics).toEqual([
      { id: 'MOISTURE', name: 'MOISTURE', unit: null, valueType: null },
      { id: 'PURITY', name: 'PURITY', unit: null, valueType: null },
    ]);
  });

  it("refuses another seller's listing (must use the product-page flow) but allows the requester's own", async () => {
    const { svc, db } = setup();
    db.product.seed({ id: 'p-other', sellerId: 'someone-else' });
    db.product.seed({ id: 'p-own', sellerId: 'buyer' });
    await expect(svc.createRequest('buyer', { agencyId: 'lab', productId: 'p-other', servicesRequested: ['MOISTURE'] } as any)).rejects.toThrow(/product page/);
    await expect(svc.createRequest('buyer', { agencyId: 'lab', productId: 'ghost', servicesRequested: ['MOISTURE'] } as any)).rejects.toThrow(/not found/);
    await expect(svc.createRequest('buyer', { agencyId: 'lab', productId: 'p-own', servicesRequested: ['MOISTURE'] } as any)).resolves.toBeDefined();
  });

  it("a test can only be linked to the requester's own order, and order ids cannot be probed", async () => {
    const { svc, db } = setup(); const base = { agencyId: 'lab', servicesRequested: ['MOISTURE'] };
    db.order.seed({ id: 'o1', buyerId: 'buyer', sellerId: 'seller' });
    for (const [who, orderId] of [['stranger', 'o1'], ['buyer', 'ghost']]) {
      await expect(svc.createRequest(who, { ...base, orderId } as any)).rejects.toThrow('Order not found');
    }
    expect(db.testingRequest.rows).toHaveLength(0);
    for (const who of ['buyer', 'seller']) await expect(svc.createRequest(who, { ...base, orderId: 'o1' } as any)).resolves.toMatchObject({ orderId: 'o1' });
  });

  it('records the sample arrangement and needs a collection address unless the requester brings the sample', async () => {
    const { svc } = setup(); const base = { agencyId: 'lab', servicesRequested: ['MOISTURE'] };
    await expect(svc.createRequest('buyer', { ...base, sampleArrangedBy: 'LAB', sampleMethod: 'SELF' } as any)).rejects.toThrow(/collected from/);
    await expect(svc.createRequest('buyer', { ...base, sampleArrangedBy: 'REQUESTER', sampleMethod: 'TRANSPORT', sampleLocation: ' ' } as any)).rejects.toThrow(/collected from/);
    const a: any = await svc.createRequest('buyer', { ...base, sampleArrangedBy: 'LAB', sampleMethod: 'SELF', sampleLocation: 'Godown 4' } as any);
    expect(a).toMatchObject({ sampleArrangedBy: 'LAB', sampleMethod: 'SELF', sampleLocation: 'Godown 4' });
    await expect(svc.createRequest('buyer', { ...base, sampleArrangedBy: 'REQUESTER', sampleMethod: 'SELF' } as any)).resolves.toMatchObject({ sampleArrangedBy: 'REQUESTER' });
    await expect(svc.createRequest('buyer', { ...base, sampleMethod: 'SELF' } as any)).rejects.toThrow(BadRequestException);
  });

  it('numbers are unique per request', async () => {
    const { svc } = setup();
    const a: any = await svc.createRequest('buyer', { agencyId: 'lab', servicesRequested: ['MOISTURE'] } as any);
    const b: any = await svc.createRequest('buyer', { agencyId: 'lab', servicesRequested: ['MOISTURE'] } as any);
    expect(a.requestNumber).not.toBe(b.requestNumber);
  });

  it('a double submit with the same Idempotency-Key returns the same request, one row', async () => {
    const { svc, db } = setup();
    const dto: any = { agencyId: 'lab', servicesRequested: ['MOISTURE'], clientRequestId: 'k-1' };
    const [a, b]: any[] = await Promise.all([svc.createRequest('buyer', { ...dto }), svc.createRequest('buyer', { ...dto })]);
    expect(a.id).toBe(b.id);
    expect(db.testingRequest.rows).toHaveLength(1);
  });

  it('still rejects services the lab does not offer', async () => {
    const { svc } = setup();
    await expect(svc.createRequest('buyer', { agencyId: 'lab', servicesRequested: ['AFLATOXIN'] } as any)).rejects.toThrow(BadRequestException);
  });
});

describe('transport request fields', () => {
  it('contact defaults to the requester profile; deadline cannot precede pickup', async () => {
    const db: any = makeFakePrisma();
  db.user.seed({
  id: 'buyer',
  phoneNumber: '+923001112223',
  profile: { fullName: 'Bilal Ahmed' },
});
    const svc = new TransportService(db, { notify: jest.fn().mockResolvedValue(undefined) } as any);
    const base: any = { pickupLocation: 'Mill', pickupCity: 'Lahore', deliveryLocation: 'Port', deliveryCity: 'Karachi', commodity: 'Rice', cargoType: 'Bagged' };
    const r: any = await svc.createRequest('buyer', { ...base });
    expect(r).toMatchObject({ contactName: 'Bilal Ahmed', contactPhone: '+923001112223', commodity: 'Rice', cargoType: 'Bagged' });
    await expect(svc.createRequest('buyer', { ...base, requiredDate: '2026-11-10', deliveryDeadline: '2026-11-09' })).rejects.toThrow(/deadline/);
    const own: any = await svc.createRequest('buyer', { ...base, contactName: 'Site Mgr', contactPhone: '0300 5556667' });
    expect(own).toMatchObject({ contactName: 'Site Mgr', contactPhone: '0300 5556667' });
  });
});
