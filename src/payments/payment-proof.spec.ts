import { PaymentProofService } from './payment-proof.service';

const file = (o: any = {}) => ({ filename: 'payment-evidence/a.png', originalname: '../a.png', mimetype: 'image/png', size: 10, ...o });
function setup(status = 'ISSUED') {
  const rows: any[] = [];
  const own = { id: 'i1', invoiceNumber: 'N-1', requesterId: 'payer', requestId: 'r1', status };
  const hit = (r: any, w: any) => Object.entries(w).every(([k, v]) => (r[k] ?? null) === v);
  const one = (row: any) => ({ findUnique: async ({ where }: any) => (where.id === 'i1' ? row : null) });
  const db: any = {
    transportInvoice: one({ ...own, providerId: 'payee' }), labInvoice: one({ ...own, labId: 'payee' }),
    warehouseInvoice: one({ id: 'i1', invoiceNumber: 'N-1', depositorId: 'payer', bookingId: 'b1', warehouse: { userId: 'payee' }, status: status === 'PAYMENT_CONFIRMED' ? 'PAID' : 'UNPAID', paymentSubmittedAt: status === 'PAYMENT_SUBMITTED' ? new Date() : null }),
    paymentProof: {
      create: async ({ data }: any) => { const r = { id: `p${rows.length + 1}`, createdAt: new Date(), ...data }; rows.push(r); return r; },
      count: async ({ where }: any) => rows.filter((r) => hit(r, where)).length, findMany: async ({ where }: any) => rows.filter((r) => hit(r, where)),
      findFirst: async ({ where }: any) => rows.find((r) => hit(r, where)) ?? null, update: async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data),
    },
    auditLog: { create: async () => ({}) }, $transaction: (list: any[]) => Promise.all(list),
  };
  const notify = jest.fn();
  return { rows, notify, svc: new PaymentProofService(db, { getPresignedUrl: async (k: string) => `signed:${k}` } as any, { notify } as any) };
}

describe.each([['transport', 'transportInvoiceId'], ['lab', 'labInvoiceId'], ['warehouse', 'warehouseInvoiceId']])('receipts on %s invoices', (kind, column) => {
  it('the payer attaches; the payee sees nothing until the payment is submitted', async () => {
    const { svc, rows, notify } = setup();
    await svc.upload(kind, 'i1', 'payer', [file()]);
    expect(rows[0]).toMatchObject({ [column]: 'i1', fileName: 'a.png', uploadedById: 'payer' });
    expect(notify).not.toHaveBeenCalled();
    expect(await svc.list(kind, 'i1', 'payer')).toHaveLength(1);
    expect(await svc.list(kind, 'i1', 'payee')).toEqual([]);
    await expect(svc.url(kind, 'i1', 'p1', 'payee')).rejects.toThrow(/not found/i);
  });
  it('after submission the payee is told, can open the file, and it cannot be removed', async () => {
    const { svc, notify } = setup('PAYMENT_SUBMITTED');
    await svc.upload(kind, 'i1', 'payer', [file()]);
    expect(notify.mock.calls.map(([n]) => n.userId)).toEqual(['payee']);
    expect(await svc.url(kind, 'i1', 'p1', 'payee')).toMatchObject({ url: 'signed:payment-evidence/a.png' });
    await expect(svc.remove(kind, 'i1', 'p1', 'payer')).rejects.toThrow(/before the payment is submitted/);
  });
  it('refuses the payee, strangers, settled invoices and bad uploads', async () => {
    const { svc } = setup();
    await expect(svc.upload(kind, 'i1', 'payee', [file()])).rejects.toThrow(/Only the person paying/);
    await expect(svc.upload(kind, 'i1', 'stranger', [file()])).rejects.toThrow(/not found/i);
    await expect(svc.list(kind, 'i1', 'stranger', 'FARMER')).rejects.toThrow(/not found/i);
    await expect(svc.upload(kind, 'i1', 'payer', [])).rejects.toThrow(/Attach/);
    await expect(svc.upload(kind, 'i1', 'payer', [file({ size: 11 * 1024 * 1024 })])).rejects.toThrow(/10 MB/);
    await expect(svc.upload(kind, 'i1', 'payer', Array(6).fill(file()))).rejects.toThrow(/up to 5/);
    await expect(setup('PAYMENT_CONFIRMED').svc.upload(kind, 'i1', 'payer', [file()])).rejects.toThrow(/open invoice/);
  });
  it('the payer can remove a receipt before submitting; staff can view', async () => {
    const { svc } = setup();
    await svc.upload(kind, 'i1', 'payer', [file()]);
    expect(await svc.list(kind, 'i1', 'mod', 'MODERATOR')).toHaveLength(1);
    await svc.remove(kind, 'i1', 'p1', 'payer');
    expect(await svc.list(kind, 'i1', 'payer')).toEqual([]);
  });
});
it('an unknown kind is not found, including object property names', async () => {
  for (const kind of ['seller', 'constructor', '__proto__']) await expect(setup().svc.list(kind, 'i1', 'payer')).rejects.toThrow(/not found/i);
});
