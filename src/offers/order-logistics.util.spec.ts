import { logisticsBlockReason, isOrderParty, counterpartyOf, LIVE_BOOKING_STATUSES } from './order-logistics.util';

describe('order logistics rules', () => {
  const order = { buyerId: 'b', sellerId: 's' };
  it('only the order parties qualify', () => {
    expect(isOrderParty(order, 'b')).toBe(true);
    expect(isOrderParty(order, 's')).toBe(true);
    expect(isOrderParty(order, 'x')).toBe(false);
  });
  it('allows accepted, open orders for both kinds', () => {
    for (const kind of ['WAREHOUSE', 'TRANSPORT'] as const) {
      expect(logisticsBlockReason({ status: 'CONFIRMED' }, kind)).toBeNull();
      expect(logisticsBlockReason({ status: 'IN_TRANSIT' }, kind)).toBeNull();
    }
  });
  it('explains why an order awaiting acceptance cannot', () => {
    expect(logisticsBlockReason({ status: 'PENDING' }, 'WAREHOUSE')).toMatch(/once the seller has accepted/);
    expect(logisticsBlockReason({ status: 'PENDING' }, 'TRANSPORT')).toMatch(/request transport once/);
  });
  it('refuses closed orders', () => {
    for (const st of ['CANCELLED', 'DISPUTED', 'COMPLETED', 'DELIVERED']) {
      expect(logisticsBlockReason({ status: st }, 'WAREHOUSE')).toMatch(new RegExp(st.toLowerCase()));
    }
  });
  it('tolerates a missing status', () => {
    expect(logisticsBlockReason({}, 'TRANSPORT')).toBeNull();
  });
  it('finds the other party', () => {
    expect(counterpartyOf(order, 'b')).toBe('s');
    expect(counterpartyOf(order, 's')).toBe('b');
    expect(counterpartyOf(order, 'x')).toBeNull();
  });
  it('live statuses match the unique index', () => {
    expect(LIVE_BOOKING_STATUSES).toEqual(['REQUESTED', 'ACCEPTED', 'ACTIVE']);
  });
});
