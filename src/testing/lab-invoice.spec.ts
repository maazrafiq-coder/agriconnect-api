import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { makeFakePrisma } from '../offers/__testing__/fake-prisma';
import { LabInvoiceService } from './lab-invoice.service';
import { TestingFlowService } from './testing-flow.service';
import { TestingService } from './testing.service';
import { assertSampleTransport } from './sample-transport.util';

function setup(over: any = {}) {
  const db = makeFakePrisma();
  const notify = jest.fn().mockResolvedValue(undefined);
  const storage: any = { putObject: jest.fn().mockResolvedValue(undefined), getPresignedUrl: jest.fn().mockResolvedValue('https://signed/x.pdf') };
  db.testingAgencyProfile.seed({ userId: 'lab', name: 'Test Lab', isActive: true });
  db.testingQuote.seed({ id: 'q2', requestId: 't1', lines: [{ name: 'Moisture', price: 1000 }, { name: 'Broken', price: 500 }], otherCharges: 250, otherChargesLabel: 'Collection', total: 1750 });
  db.testingRequest.seed({
    id: 't1', requestNumber: 'TST-2026-000001', requesterId: 'buyer', agencyId: 'lab', sellerId: 'seller', status: 'ASSIGNED', currentQuoteId: 'q2', fee: 1750,
    servicesRequested: ['Moisture', 'Broken'], requestedMetrics: [], sampleArrangedBy: 'LAB', sampleMethod: null, ...over,
  });
  return {
    db, notify, inv: new LabInvoiceService(db, storage, { notify } as any), flow: new TestingFlowService(db, { notify } as any),
    svc: new TestingService(db, { notify } as any, storage),
  };
}
const pay = { reference: 'BANK-1' } as any;

describe('LabInvoiceService', () => {
  it('invoices the approved quotation, before any testing has happened', async () => {
    const { inv, notify } = setup();
    const i: any = await inv.issue('lab', 't1');
    expect(i).toMatchObject({ status: 'ISSUED', amount: 1750, version: 1, dueDate: null, downloadUrl: 'https://signed/x.pdf' });
    expect(i.invoiceNumber).toMatch(/^LINV-\d{4}-\d{6}$/);
    expect(i.lines).toEqual([{ label: 'Laboratory test: Moisture', amount: 1000 }, { label: 'Laboratory test: Broken', amount: 500 }, { label: 'Collection', amount: 250 }]);
    expect(notify.mock.calls.map(([n]: any) => n.userId)).toEqual(['buyer']); // the seller is never told
  });
  it('the lines always add up to the approved fee', async () => {
    const { inv } = setup({ currentQuoteId: null, fee: 900 });
    expect((await inv.issue('lab', 't1') as any).lines).toEqual([{ label: 'Laboratory tests: Moisture, Broken', amount: 900 }]);
  });
  it.each(['REQUESTED', 'QUOTED', 'QUOTE_REJECTED', 'CANCELLED'])('refuses while %s', async (status) => {
    await expect(setup({ status }).inv.issue('lab', 't1')).rejects.toThrow(/approves your quotation/);
  });
  it('refuses another laboratory, a past due date and a second live invoice', async () => {
    const { inv } = setup();
    await expect(inv.issue('lab2', 't1')).rejects.toThrow(NotFoundException);
    await expect(inv.issue('lab', 't1', { dueDate: '2020-01-01' })).rejects.toThrow(/past/);
    await inv.issue('lab', 't1');
    await expect(inv.issue('lab', 't1')).rejects.toThrow(/already has an active invoice/);
  });
  it('payment: requester submits, laboratory sends back or confirms, and the test is marked paid', async () => {
    const { inv, db } = setup();
    const { id }: any = await inv.issue('lab', 't1');
    await expect(inv.submitPayment(id, 'lab', pay)).rejects.toThrow(ForbiddenException);
    await expect(inv.confirmPayment(id, 'lab')).rejects.toThrow(/submitted payment/);
    await inv.submitPayment(id, 'buyer', pay);
    expect(await inv.rejectPayment(id, 'lab', 'Not in our account')).toMatchObject({ status: 'ISSUED', paymentRejectedNote: 'Not in our account' });
    await inv.submitPayment(id, 'buyer', pay);
    await expect(inv.confirmPayment(id, 'buyer')).rejects.toThrow(ForbiddenException);
    expect(await inv.confirmPayment(id, 'lab')).toMatchObject({ status: 'PAYMENT_CONFIRMED' });
    expect(db.testingRequest.rows[0].paymentStatus).toBe('PAID');
    await expect(inv.void(id, 'lab', 'a mistake')).rejects.toThrow(/cannot be voided/);
  });
  it('replace voids the old one and issues version 2', async () => {
    const { inv } = setup();
    const a: any = await inv.issue('lab', 't1');
    const b: any = await inv.replace(a.id, 'lab', 'Wrong due date');
    expect(b).toMatchObject({ version: 2, status: 'ISSUED' });
    expect((await inv.forRequest('t1', 'buyer')).map((i: any) => i.status).sort()).toEqual(['ISSUED', 'VOID']);
  });
  it('the seller and strangers cannot read or act on it; staff can read it', async () => {
    const { inv } = setup();
    const { id }: any = await inv.issue('lab', 't1');
    for (const who of ['seller', 'stranger']) {
      await expect(inv.get(id, who, 'FARMER')).rejects.toThrow(NotFoundException);
      await expect(inv.forRequest('t1', who, 'FARMER')).rejects.toThrow(NotFoundException);
      await expect(inv.submitPayment(id, who, pay)).rejects.toThrow(NotFoundException);
    }
    await expect(inv.get(id, 'admin', 'ADMIN')).resolves.toMatchObject({ id });
  });
  it('cancelling the test voids an unpaid invoice', async () => {
    const { inv, svc } = setup();
    const { id }: any = await inv.issue('lab', 't1');
    await svc.updateStatus('t1', 'buyer', 'CANCELLED' as any);
    expect(await inv.get(id, 'buyer')).toMatchObject({ status: 'VOID', voidReason: 'The test was cancelled' });
  });
});

describe('the laboratory chooses how it collects a sample it arranges', () => {
  it('records the choice and tells the requester and the seller', async () => {
    const { flow, notify, db } = setup();
    await flow.setSampleMethod('lab', 't1', 'TRANSPORT');
    expect(db.testingRequest.rows[0].sampleMethod).toBe('TRANSPORT');
    expect(notify.mock.calls.map(([n]: any) => n.userId)).toEqual(['buyer', 'seller']);
    expect(db.testingStatusEvent.rows).toHaveLength(1);
    await flow.setSampleMethod('lab', 't1', 'TRANSPORT'); // same again: nothing happens
    expect(notify).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['another laboratory', 'lab2', {}, /not found/i],
    ['the requester', 'buyer', {}, /not found/i],
    ['a request the seller has not answered', 'lab', { status: 'AWAITING_SELLER' }, /not found/i],
    ['a sample the requester arranges', 'lab', { sampleArrangedBy: 'REQUESTER', sampleMethod: 'SELF' }, /requester arranges/],
    ['a collected sample', 'lab', { status: 'SAMPLE_COLLECTED' }, /no longer/],
  ])('refuses %s', async (_l, who, over, msg) => {
    await expect(setup(over).flow.setSampleMethod(who, 't1', 'SELF')).rejects.toThrow(msg);
  });
  it('refuses while transport is booked for the sample', async () => {
    const { flow, db } = setup({ sampleMethod: 'TRANSPORT' });
    db.transportRequest.seed({ testingRequestId: 't1', status: 'BOOKED' });
    await expect(flow.setSampleMethod('lab', 't1', 'SELF')).rejects.toThrow(/Cancel the sample transport/);
  });
  it('transport cannot be booked before the choice is made', async () => {
    await expect(assertSampleTransport(setup().db, 't1', 'lab')).rejects.toThrow(/Choose how you will collect/);
  });
});
