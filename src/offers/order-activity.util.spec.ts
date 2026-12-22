import { buildOrderActivity } from './order-activity.util';

const T = (m: number, s = 0) => new Date(Date.UTC(2026, 11, 19, 9, m, s)).toISOString();
const base = (o: any = {}) => ({ createdAt: T(0), status: 'CONFIRMED', buyerConfirmedAt: T(0), sellerAcceptedAt: null, ...o });
const titles = (ev: any[]) => ev.map(e => e.title);

describe('order activity trail', () => {
  it('shows only what the records say, in time order, each with its own timestamp', () => {
    const ev = buildOrderActivity({
      viewer: 'BUYER',
      order: base({ sellerAcceptedAt: T(5), status: 'COMPLETED' }),
      statusHistory: [
        { id: 'h1', status: 'PENDING', createdAt: T(0) }, { id: 'h2', status: 'CONFIRMED', createdAt: T(5) },
        { id: 'h3', status: 'IN_TRANSIT', createdAt: T(30) }, { id: 'h4', status: 'DELIVERED', createdAt: T(60) }, { id: 'h5', status: 'COMPLETED', createdAt: T(61) },
      ],
    });
    expect(titles(ev)).toEqual(['Order created', 'Buyer confirmed the order', 'Seller accepted the order', 'Order in transit', 'Buyer confirmed delivery', 'Order completed']);
    expect(ev.map(e => e.at)).toEqual([T(0), T(0), T(5), T(30), T(60), T(61)]);
    expect(ev.every(e => e.outcome === 'COMPLETED')).toBe(true);
  });

  it('an order awaiting acceptance is pending; a declined one is rejected with its reason', () => {
    const pending = buildOrderActivity({ viewer: 'SELLER', order: base({ status: 'PENDING' }) });
    expect(pending[0]).toMatchObject({ title: 'Order created', outcome: 'PENDING' });
    const declined = buildOrderActivity({ viewer: 'BUYER', order: base({ status: 'CANCELLED', sellerDeclinedAt: T(4), sellerDeclineReason: 'Out of stock' }) });
    expect(declined.find(e => e.title === 'Seller declined the order')).toMatchObject({ outcome: 'REJECTED', detail: 'Out of stock' });
  });

  it('an order from before the acceptance step shows its own confirmed entry; newer ones do not duplicate it', () => {
    const old = buildOrderActivity({ viewer: 'BUYER', order: base({ buyerConfirmedAt: null }), statusHistory: [{ id: 'a', status: 'CONFIRMED', createdAt: T(0) }] });
    expect(titles(old)).toContain('Order confirmed');
    const fresh = buildOrderActivity({ viewer: 'BUYER', order: base(), statusHistory: [{ id: 'a', status: 'CONFIRMED', createdAt: T(0) }] });
    expect(titles(fresh)).not.toContain('Order confirmed');
  });

  it('a dispute is pending only while it is the current state', () => {
    const open = buildOrderActivity({ viewer: 'BUYER', order: base({ status: 'DISPUTED' }), statusHistory: [{ id: 'd', status: 'DISPUTED', createdAt: T(9), note: 'Wrong grade' }] });
    expect(open.find(e => e.title === 'Dispute raised')).toMatchObject({ outcome: 'PENDING', detail: 'Wrong grade' });
    const resolved = buildOrderActivity({ viewer: 'BUYER', order: base({ status: 'COMPLETED' }), statusHistory: [{ id: 'd', status: 'DISPUTED', createdAt: T(9) }, { id: 'c', status: 'COMPLETED', createdAt: T(20) }] });
    expect(resolved.find(e => e.title === 'Dispute raised')!.outcome).toBe('COMPLETED');
  });

  describe('invoice and payment', () => {
    const inv = (o: any = {}) => ({ id: 'i1', invoiceNumber: 'SINV-1', status: 'PAYMENT_CONFIRMED', issuedAt: T(10), paymentSubmittedAt: T(20), paymentConfirmedAt: T(25), evidence: [], ...o });
    it('lists issue, submission, proof, and the seller confirming receipt as separate entries', () => {
      const ev = buildOrderActivity({
        viewer: 'BUYER', order: base(), invoices: [inv({ evidence: [{ createdAt: T(20, 1) }, { createdAt: T(20, 2) }] })],
        audit: [{ id: 'a1', action: 'seller_invoice_payment_submitted', entityId: 'i1', createdAt: T(20), details: { reference: 'TXN-9' } }],
      });
      expect(titles(ev)).toEqual(['Order created', 'Buyer confirmed the order', 'Invoice issued', 'Buyer submitted payment', 'Buyer uploaded proof of payment', 'Seller confirmed receipt of payment']);
      expect(ev.find(e => e.title === 'Buyer submitted payment')!.detail).toContain('reference TXN-9');
      expect(ev.find(e => e.title === 'Buyer uploaded proof of payment')!.detail).toBe('2 files');
      expect(ev.filter(e => e.title === 'Buyer submitted payment')).toHaveLength(1); // audit + invoice timestamp not doubled
    });
    it('a payment sent back keeps its submission and shows the rejection', () => {
      const ev = buildOrderActivity({
        viewer: 'BUYER', order: base(), invoices: [inv({ status: 'ISSUED', paymentSubmittedAt: null, paymentConfirmedAt: null })],
        audit: [
          { id: 'a1', action: 'seller_invoice_payment_submitted', entityId: 'i1', createdAt: T(20), details: { reference: 'TXN-9' } },
          { id: 'a2', action: 'seller_invoice_payment_rejected', entityId: 'i1', createdAt: T(22), details: { reason: 'Not in account' } },
        ],
      });
      expect(ev.find(e => e.title === 'Buyer submitted payment')!.outcome).toBe('COMPLETED');
      expect(ev.find(e => e.title === 'Seller reported payment not received')).toMatchObject({ outcome: 'REJECTED', detail: 'SINV-1 · Not in account' });
    });
    it('a submitted payment still waiting is pending', () => {
      const ev = buildOrderActivity({ viewer: 'SELLER', order: base(), invoices: [inv({ status: 'PAYMENT_SUBMITTED', paymentConfirmedAt: null })] });
      expect(ev.find(e => e.title === 'Buyer submitted payment')!.outcome).toBe('PENDING');
      expect(titles(ev)).not.toContain('Seller confirmed receipt of payment');
    });
    it('the seller does not see proof uploads before payment is submitted', () => {
      const issued = inv({ status: 'ISSUED', paymentSubmittedAt: null, paymentConfirmedAt: null, evidence: [{ createdAt: T(15) }] });
      expect(titles(buildOrderActivity({ viewer: 'SELLER', order: base(), invoices: [issued] }))).not.toContain('Buyer uploaded proof of payment');
      expect(titles(buildOrderActivity({ viewer: 'BUYER', order: base(), invoices: [issued] }))).toContain('Buyer uploaded proof of payment');
    });
    it('a voided invoice is rejected with its reason', () => {
      const ev = buildOrderActivity({ viewer: 'BUYER', order: base(), invoices: [inv({ status: 'VOID', voidedAt: T(30), voidReason: 'Wrong amount', paymentSubmittedAt: null, paymentConfirmedAt: null })] });
      expect(ev.find(e => e.title === 'Invoice voided')).toMatchObject({ outcome: 'REJECTED', detail: 'SINV-1 · Wrong amount' });
    });
    it('never exposes fees or amounts', () => {
      const ev = buildOrderActivity({ viewer: 'BUYER', order: base(), invoices: [inv({ platformFee: 5000, sellerNet: 45000, orderAmount: 50000 })] });
      expect(JSON.stringify(ev)).not.toMatch(/5000|45000|50000|platformFee|sellerNet/);
    });
  });

  describe('warehouse and transport', () => {
    it('a requested booking is pending, then confirmed; a rejected one shows why', () => {
      const requested = buildOrderActivity({ viewer: 'BUYER', order: base(), bookings: [{ id: 'b', bookingSeq: 7, createdAt: T(10), status: 'REQUESTED', warehouse: { name: 'Allied' } }] });
      expect(requested.find(e => e.title === 'Warehouse requested')).toMatchObject({ outcome: 'PENDING' });
      const accepted = buildOrderActivity({ viewer: 'SELLER', order: base(), bookings: [{ id: 'b', bookingSeq: 7, createdAt: T(10), acceptedAt: T(15), status: 'ACCEPTED', warehouse: { name: 'Allied' } }] });
      expect(accepted.find(e => e.title === 'Warehouse requested')!.outcome).toBe('COMPLETED');
      expect(accepted.find(e => e.title === 'Warehouse confirmed')!.at).toBe(T(15));
      const rejected = buildOrderActivity({ viewer: 'BUYER', order: base(), bookings: [{ id: 'b', createdAt: T(10), rejectedAt: T(12), rejectionReason: 'Full', status: 'REJECTED' }] });
      expect(rejected.find(e => e.title === 'Warehouse declined the booking')).toMatchObject({ outcome: 'REJECTED' });
      expect(rejected.find(e => e.title === 'Warehouse declined the booking')!.detail).toContain('Full');
    });
    it('goods received and receipt come from their own records', () => {
      const ev = buildOrderActivity({ viewer: 'BUYER', order: base(), bookings: [{ id: 'b', createdAt: T(10), status: 'ACTIVE', goodsReceiptNote: { receivedAt: T(40), grnNumber: 'GRN-1' }, receipt: { createdAt: T(45), receiptNumber: 'DWR-1' } }] });
      expect(titles(ev)).toEqual(expect.arrayContaining(['Goods received at the warehouse', 'Warehouse receipt issued']));
    });
    it('transport shows requested-pending, quote, confirmation, pickup and delivery with their own times; no price', () => {
      const ev = buildOrderActivity({ viewer: 'SELLER', order: base(), transport: { requestNumber: 'TRQ-1', status: 'DELIVERED', createdAt: T(10), quotedAt: T(12), orderConfirmedAt: T(14), pickedUpAt: T(20), deliveredAt: T(50), quotedPrice: 12345, agreedPrice: 12345 } });
      expect(titles(ev).filter(t => /ransport|picked|quote/i.test(t))).toEqual(['Transport requested', 'Transporter sent a quote', 'Transport confirmed', 'Goods picked up', 'Transport delivered the goods']);
      expect(JSON.stringify(ev)).not.toMatch(/12345/);
      const waiting = buildOrderActivity({ viewer: 'BUYER', order: base(), transport: { requestNumber: 'TRQ-1', status: 'REQUESTED', createdAt: T(10) } });
      expect(waiting.find(e => e.title === 'Transport requested')!.outcome).toBe('PENDING');
      const cancelled = buildOrderActivity({ viewer: 'BUYER', order: base(), transport: { requestNumber: 'TRQ-1', status: 'CANCELLED', createdAt: T(10) } });
      expect(cancelled.find(e => e.title === 'Transport requested')!.outcome).toBe('REJECTED');
    });
  });

  describe('laboratory', () => {
    const test = (o: any = {}) => ({ id: 't1', requestNumber: 'TST-1', status: 'COMPLETED', createdAt: T(10), sellerId: 's1', statusEvents: [
      { id: 'e1', fromStatus: null, toStatus: 'REQUESTED', createdAt: T(10), actorRole: 'BUYER' },
      { id: 'e2', fromStatus: 'REQUESTED', toStatus: 'QUOTED', createdAt: T(12), actorRole: 'LAB', comment: 'Fee Rs 9000' },
      { id: 'e3', fromStatus: 'QUOTED', toStatus: 'ASSIGNED', createdAt: T(14), actorRole: 'BUYER' },
      { id: 'e4', fromStatus: 'ASSIGNED', toStatus: 'SAMPLE_COLLECTED', createdAt: T(30), actorRole: 'LAB' },
      { id: 'e5', fromStatus: 'SAMPLE_COLLECTED', toStatus: 'COMPLETED', createdAt: T(50), actorRole: 'LAB' },
    ], ...o });
    it('buyer sees every step; earlier pending steps are settled once the test moved on', () => {
      const ev = buildOrderActivity({ viewer: 'BUYER', order: base(), tests: [test()] });
      expect(titles(ev).filter(t => /ab|ample|uotation/.test(t))).toEqual(['Lab test requested', 'Laboratory sent a quotation', 'Lab test confirmed', 'Sample collected', 'Lab test completed']);
      expect(ev.find(e => e.title === 'Lab test requested')!.outcome).toBe('COMPLETED');
    });
    it('the seller never sees the quotation step or lab pricing', () => {
      const ev = buildOrderActivity({ viewer: 'SELLER', order: base(), viewerId: 's1', tests: [test()] });
      expect(titles(ev)).not.toContain('Laboratory sent a quotation');
      expect(JSON.stringify(ev)).not.toMatch(/9000|Fee|quot/i);
      expect(titles(ev)).toEqual(expect.arrayContaining(['Sample collected', 'Lab test completed']));
    });
    it('a test awaiting someone else\'s seller is hidden from a different seller', () => {
      const t = test({ status: 'AWAITING_SELLER', sellerId: 'other', statusEvents: [{ id: 'e', toStatus: 'AWAITING_SELLER', createdAt: T(10) }] });
      expect(buildOrderActivity({ viewer: 'SELLER', order: base(), viewerId: 's1', tests: [t] }).some(e => e.area === 'lab')).toBe(false);
      expect(buildOrderActivity({ viewer: 'BUYER', order: base(), tests: [t] }).some(e => e.area === 'lab')).toBe(true);
    });
    it('a test with no recorded events shows only its request, pending', () => {
      const ev = buildOrderActivity({ viewer: 'BUYER', order: base(), tests: [test({ statusEvents: [], status: 'REQUESTED' })] });
      expect(ev.filter(e => e.area === 'lab')).toEqual([expect.objectContaining({ title: 'Lab test requested', outcome: 'PENDING' })]);
    });
  });

  it('never invents entries for an order with no other records', () => {
    const ev = buildOrderActivity({ viewer: 'BUYER', order: { createdAt: T(0), status: 'CONFIRMED' } });
    expect(titles(ev)).toEqual(['Order created']);
  });
});
