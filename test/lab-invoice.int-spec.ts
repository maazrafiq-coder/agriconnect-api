/** Laboratory invoices and payment receipts against a REAL Postgres (see test/transport.int-spec.ts for how to run). */
import { PrismaClient } from '@prisma/client';
import { TestingService } from '../src/testing/testing.service';
import { TestingFlowService } from '../src/testing/testing-flow.service';
import { LabInvoiceService } from '../src/testing/lab-invoice.service';
import { PaymentProofService } from '../src/payments/payment-proof.service';
import { buildServices, connect, describeDb, makeUser } from './helpers/integration';

describeDb('Laboratory invoices (real database)', () => {
  let prisma: PrismaClient; let testing: TestingService; let invoices: LabInvoiceService; let proofs: PaymentProofService; let flow: TestingFlowService;
  const storage: any = { putObject: async () => undefined, getPresignedUrl: async (k: string) => `signed:${k}` };
  beforeAll(async () => {
    prisma = await connect(); const notes = buildServices(prisma).notifications;
    testing = new TestingService(prisma as any, notes, storage); invoices = new LabInvoiceService(prisma as any, storage, notes);
    proofs = new PaymentProofService(prisma as any, storage, notes); flow = new TestingFlowService(prisma as any, notes);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  async function approvedTest() {
    const [buyer, lab] = [await makeUser(prisma, 'BUYER'), await makeUser(prisma, 'TESTING_AGENCY')];
    await prisma.testingAgencyProfile.create({ data: { userId: lab.id, name: 'IT Lab', city: 'Lahore', province: 'Punjab', services: ['Moisture'], basePrice: 1000, turnaroundHours: 48 } as any });
    const t: any = await testing.createRequest(buyer.id, { agencyId: lab.id, servicesRequested: ['Moisture'], sampleArrangedBy: 'LAB', sampleLocation: 'Godown 4' } as any);
    expect(t.sampleMethod).toBeNull();
    await prisma.testingRequest.update({ where: { id: t.id }, data: { status: 'ASSIGNED', fee: 1500 } });
    return { buyer, lab, id: t.id as string };
  }

  it('one live invoice per test, even with simultaneous requests; the full payment round works', async () => {
    const { buyer, lab, id } = await approvedTest();
    expect(await flow.setSampleMethod(lab.id, id, 'SELF')).toMatchObject({ sampleMethod: 'SELF' });
    const tries = await Promise.allSettled(Array.from({ length: 6 }, () => invoices.issue(lab.id, id)));
    expect(tries.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const row = await prisma.labInvoice.findFirstOrThrow({ where: { requestId: id } });
    await expect(prisma.labInvoice.create({ data: { invoiceNumber: `DUP-${row.id}`, requestId: id, labId: lab.id, requesterId: buyer.id, lines: [], amount: 1 } })).rejects.toMatchObject({ code: 'P2002' });

    await proofs.upload('lab', row.id, buyer.id, [{ filename: 'payment-evidence/x.png', originalname: 'x.png', mimetype: 'image/png', size: 5 }]);
    expect(await proofs.list('lab', row.id, lab.id)).toEqual([]);
    await invoices.submitPayment(row.id, buyer.id, { reference: 'BANK-1' } as any);
    const [file]: any[] = await proofs.list('lab', row.id, lab.id);
    expect(await proofs.url('lab', row.id, file.id, lab.id)).toMatchObject({ url: 'signed:payment-evidence/x.png' });
    await invoices.confirmPayment(row.id, lab.id);
    const [mine]: any[] = await testing.getMyRequests(buyer.id, 'requester');
    expect(mine).toMatchObject({ paymentStatus: 'PAID', invoices: [{ status: 'PAYMENT_CONFIRMED' }] });
    expect(mine.invoices[0]).not.toHaveProperty('s3Key');
    const [theirs]: any[] = (await testing.getMyAgency(lab.id)).recentRequests;
    expect(theirs.invoices).toHaveLength(1);
  });

  it('a receipt belongs to exactly one invoice', async () => {
    const { buyer, lab, id } = await approvedTest();
    const inv: any = await invoices.issue(lab.id, id);
    const data = { uploadedById: buyer.id, s3Key: 'k', fileName: 'f', mimeType: 'image/png', sizeBytes: 1 };
    await expect(prisma.paymentProof.create({ data })).rejects.toThrow(/payment_proofs_one_invoice/);
    await expect(prisma.paymentProof.create({ data: { ...data, labInvoiceId: inv.id } })).resolves.toBeDefined();
  });
});
