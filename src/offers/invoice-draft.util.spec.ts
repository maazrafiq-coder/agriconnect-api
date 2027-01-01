import { buildInvoiceDraft, invoicePreviewToken } from './invoice-draft.util';

const order = (over: any = {}): any => ({
  id: 'o1', totalAmount: 50000, unitPrice: 100, quantity: 500,
  paymentTermsSnapshot: { type: 'FULL_ADVANCE' },
  platformFeePct: 1.5, platformFee: 750, netSellerAmount: 49250,
  offer: { quantity: 500, product: { name: 'Basmati', unit: 'kg' } }, statusHistory: [], ...over,
});

describe('buildInvoiceDraft', () => {
  it('computes the same numbers the issued invoice will carry', () => {
    const d = buildInvoiceDraft(order(), new Date('2026-12-19T10:00:00Z'));
    expect(d).toMatchObject({ orderAmount: 50000, unitPrice: 100, quantity: 500, platformFee: 750, sellerNet: 49250 });
    expect(d.itemDescription).toBe('Basmati - 500 kg @ ₨100');
    expect(d.schedule.length).toBeGreaterThan(0);
  });
  it('falls back to total / quantity when the order has no stored unit price', () => {
    expect(buildInvoiceDraft(order({ unitPrice: null }), new Date()).unitPrice).toBe(100);
  });
  it('handles legacy orders without a terms snapshot', () => {
    expect(buildInvoiceDraft(order({ paymentTermsSnapshot: null }), new Date()).paymentTermsSnapshot).toBeNull();
  });
});

describe('invoicePreviewToken', () => {
  const base = { orderAmount: 50000, unitPrice: 100, quantity: 500, paymentTermsSnapshot: { type: 'FULL_ADVANCE' } };
  it('is stable for the same order and changes when anything the seller reviewed changes', () => {
    const t = invoicePreviewToken('o1', base, 1);
    expect(invoicePreviewToken('o1', { ...base }, 1)).toBe(t);
    expect(invoicePreviewToken('o2', base, 1)).not.toBe(t);
    expect(invoicePreviewToken('o1', { ...base, orderAmount: 50001 }, 1)).not.toBe(t);
    expect(invoicePreviewToken('o1', { ...base, quantity: 400 }, 1)).not.toBe(t);
    expect(invoicePreviewToken('o1', { ...base, paymentTermsSnapshot: { type: 'COD' } }, 1)).not.toBe(t);
    expect(invoicePreviewToken('o1', base, 2)).not.toBe(t);
  });
  it('does not depend on the time of the preview', () => {
    const a = buildInvoiceDraft(order(), new Date('2026-12-19T10:00:00Z'));
    const b = buildInvoiceDraft(order(), new Date('2026-12-20T10:00:00Z'));
    expect(invoicePreviewToken('o1', a, 1)).toBe(invoicePreviewToken('o1', b, 1));
  });
});
