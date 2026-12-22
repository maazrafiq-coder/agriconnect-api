// Service rules for proof of payment, run against in-memory fakes (no database, no generated Prisma client).
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../common/utils/audit.util', () => ({ recordAudit: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../notifications/destinations', () => ({ destination: (...a: any[]) => ({ dest: a }) }));
jest.mock('../notifications/notifications.service', () => ({ NotificationsService: class {} }));
jest.mock('../common/storage/storage.service', () => ({ StorageService: class {} }));

import { InvoiceEvidenceService } from './invoice-evidence.service';

function setup(status = 'ISSUED') {
  const invoice: any = { id: 'inv1', orderId: 'o1', sellerId: 's1', buyerId: 'b1', status, invoiceNumber: 'INV-1' };
  const rows: any[] = [];
  const prisma: any = {
    sellerInvoice: { findUnique: jest.fn(async () => invoice) },
    invoicePaymentEvidence: {
      count: jest.fn(async () => rows.filter(r => !r.removedAt).length),
      create: jest.fn(async ({ data }: any) => { const r = { id: `e${rows.length + 1}`, createdAt: new Date(), removedAt: null, ...data }; rows.push(r); return r; }),
      findMany: jest.fn(async () => rows.filter(r => !r.removedAt)),
      findUnique: jest.fn(async ({ where }: any) => rows.find(r => r.id === where.id) ?? null),
      update: jest.fn(async ({ where, data }: any) => Object.assign(rows.find(r => r.id === where.id), data)),
    },
  };
  const storage: any = { getPresignedUrl: jest.fn(async (k: string) => `https://signed/${k}`) };
  const notifications: any = { notify: jest.fn(async () => undefined) };
  const svc = new InvoiceEvidenceService(prisma, storage, notifications);
  return { svc, invoice, rows, prisma, storage, notifications };
}
const f = (name = 'p.png') => ({ filename: `payment-evidence/${name}`, originalname: `../${name}`, mimetype: 'image/png', size: 1000 });

describe('InvoiceEvidenceService', () => {
  it('buyer uploads while ISSUED: stored with a clean name, seller is NOT notified yet', async () => {
    const { svc, rows, notifications } = setup('ISSUED');
    const out = await svc.upload('inv1', 'b1', [f()]);
    expect(out).toHaveLength(1);
    expect(rows[0].fileName).toBe('p.png');
    expect(rows[0].orderId).toBe('o1');
    expect(notifications.notify).not.toHaveBeenCalled();
  });
  it('buyer adds proof after submitting: seller is notified once', async () => {
    const { svc, notifications } = setup('PAYMENT_SUBMITTED');
    await svc.upload('inv1', 'b1', [f('a.png'), f('b.png')]);
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(notifications.notify.mock.calls[0][0].userId).toBe('s1');
  });
  it('seller and strangers cannot upload; strangers get 404', async () => {
    const { svc } = setup('ISSUED');
    await expect(svc.upload('inv1', 's1', [f()])).rejects.toThrow(/Only the buyer/);
    await expect(svc.upload('inv1', 'zzz', [f()])).rejects.toThrow(/not found/i);
  });
  it('refuses upload once paid or void, with no files, too many, or oversize', async () => {
    await expect(setup('PAYMENT_CONFIRMED').svc.upload('inv1', 'b1', [f()])).rejects.toThrow(/open invoice/);
    await expect(setup('VOID').svc.upload('inv1', 'b1', [f()])).rejects.toThrow(/open invoice/);
    await expect(setup().svc.upload('inv1', 'b1', [])).rejects.toThrow(/Attach a screenshot/);
    await expect(setup().svc.upload('inv1', 'b1', Array.from({ length: 6 }, () => f()))).rejects.toThrow(/up to 5/);
    await expect(setup().svc.upload('inv1', 'b1', [{ ...f(), size: 11 * 1024 * 1024 }])).rejects.toThrow(/10 MB/);
  });
  it('caps an invoice at 10 files', async () => {
    const { svc } = setup('ISSUED');
    for (let i = 0; i < 2; i++) await svc.upload('inv1', 'b1', Array.from({ length: 5 }, (_, j) => f(`${i}${j}.png`)));
    await expect(svc.upload('inv1', 'b1', [f('x.png')])).rejects.toThrow(/at most 10/);
  });
  it('seller sees an empty list before submission and the files after', async () => {
    const issued = setup('ISSUED'); await issued.svc.upload('inv1', 'b1', [f()]);
    expect(await issued.svc.list('inv1', 's1')).toEqual([]);
    const submitted = setup('PAYMENT_SUBMITTED'); await submitted.svc.upload('inv1', 'b1', [f()]);
    expect(await submitted.svc.list('inv1', 's1')).toHaveLength(1);
    expect(await submitted.svc.list('inv1', 'x', 'ADMIN')).toHaveLength(1);
  });
  it('signed link: allowed for the seller after submission, 404 before and for strangers; the key is not leaked in lists', async () => {
    const s = setup('PAYMENT_SUBMITTED'); await s.svc.upload('inv1', 'b1', [f()]);
    expect((await s.svc.url('inv1', 'e1', 's1')).url).toContain('https://signed/');
    expect(s.storage.getPresignedUrl).toHaveBeenCalledWith('payment-evidence/p.png', 300);
    expect(JSON.stringify(await s.svc.list('inv1', 'b1'))).not.toContain('s3Key');
    await expect(s.svc.url('inv1', 'e1', 'stranger')).rejects.toThrow(/not found/i);
    const early = setup('ISSUED'); await early.svc.upload('inv1', 'b1', [f()]);
    await expect(early.svc.url('inv1', 'e1', 's1')).rejects.toThrow(/not found/i);
  });
  it('remove is soft, uploader buyer only, ISSUED only', async () => {
    const s = setup('ISSUED'); await s.svc.upload('inv1', 'b1', [f()]);
    await expect(s.svc.remove('inv1', 'e1', 's1')).rejects.toThrow();
    await s.svc.remove('inv1', 'e1', 'b1');
    expect(s.rows[0].removedAt).toBeInstanceOf(Date);
    expect(s.prisma.invoicePaymentEvidence.update).toHaveBeenCalledTimes(1);
    expect(await s.svc.list('inv1', 'b1')).toEqual([]);
    const locked = setup('PAYMENT_SUBMITTED'); await locked.svc.upload('inv1', 'b1', [f()]);
    await expect(locked.svc.remove('inv1', 'e1', 'b1')).rejects.toThrow(/before the payment is submitted/);
  });
});
