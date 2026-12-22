import { decideAcceptance, parseAcceptanceFlag, initialOrderStatus, ORDER_STATUS_LABEL } from './order-acceptance.util';
import { formatDocumentNumber } from '../common/utils/document-number.util';

const order = (over: any = {}) => ({ status: 'PENDING', sellerId: 's1', buyerId: 'b1', sellerAcceptedAt: null, ...over });

describe('decideAcceptance', () => {
  it('lets the seller accept a pending order (-> CONFIRMED) or decline it with a reason (-> CANCELLED)', () => {
    expect(decideAcceptance(order(), 's1', 'accept')).toEqual({ kind: 'proceed', to: 'CONFIRMED' });
    expect(decideAcceptance(order(), 's1', 'decline', 'Out of stock now')).toEqual({ kind: 'proceed', to: 'CANCELLED' });
  });
  it('refuses the buyer and strangers', () => {
    expect(decideAcceptance(order(), 'b1', 'accept')).toMatchObject({ kind: 'deny', code: 'forbidden', message: expect.stringMatching(/Only the seller/) });
    expect(decideAcceptance(order(), 'x9', 'accept')).toMatchObject({ kind: 'deny', code: 'forbidden', message: 'Access denied' });
    expect(decideAcceptance(order(), 'b1', 'decline', 'valid reason')).toMatchObject({ kind: 'deny', code: 'forbidden' });
  });
  it('a decline needs a reason of at least 5 characters', () => {
    for (const r of [undefined, '', '   ', 'no', ' ab  ']) {
      expect(decideAcceptance(order(), 's1', 'decline', r)).toMatchObject({ kind: 'deny', code: 'bad-request' });
    }
    expect(decideAcceptance(order(), 's1', 'decline', '  fiver ').kind).toBe('proceed');
  });
  it('is idempotent: repeating an accept or decline does nothing and says so', () => {
    expect(decideAcceptance(order({ status: 'CONFIRMED', sellerAcceptedAt: new Date() }), 's1', 'accept').kind).toBe('already');
    expect(decideAcceptance(order({ status: 'CANCELLED' }), 's1', 'decline', 'valid reason').kind).toBe('already');
  });
  it('only a pending order can be accepted or declined', () => {
    for (const status of ['CONFIRMED', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED', 'CANCELLED', 'DISPUTED']) {
      expect(decideAcceptance(order({ status }), 's1', 'accept').kind).toBe('deny');
    }
    // grandfathered orders (CONFIRMED before this feature, never "accepted") are refused, not re-accepted
    expect(decideAcceptance(order({ status: 'CONFIRMED' }), 's1', 'accept')).toMatchObject({ kind: 'deny', code: 'bad-request' });
    expect(decideAcceptance(order({ status: 'IN_TRANSIT' }), 's1', 'decline', 'valid reason')).toMatchObject({ kind: 'deny' });
  });
});

describe('acceptance feature flag', () => {
  it('is OFF unless the stored value is exactly "true"', () => {
    expect(parseAcceptanceFlag('true')).toBe(true);
    expect(parseAcceptanceFlag(' TRUE ')).toBe(true);
    for (const v of [undefined, null, '', 'false', '1', 'yes', 'on']) expect(parseAcceptanceFlag(v as any)).toBe(false);
  });
  it('off keeps today\'s behaviour (CONFIRMED); on creates PENDING', () => {
    expect(initialOrderStatus(false)).toBe('CONFIRMED');
    expect(initialOrderStatus(true)).toBe('PENDING');
    expect(ORDER_STATUS_LABEL.PENDING).toBe('Awaiting seller acceptance');
  });
});

describe('order numbers', () => {
  it('use ORD-YYYY-nnnnnn from the order sequence and creation year', () => {
    expect(formatDocumentNumber('ORD', 123, new Date('2026-12-19T10:00:00Z'))).toBe('ORD-2026-000123');
    expect(formatDocumentNumber('ORD', 1, '2027-03-01T12:00:00Z')).toBe('ORD-2027-000001');
    expect(formatDocumentNumber('ORD', 1234567, new Date('2026-06-01T12:00:00Z'))).toBe('ORD-2026-1234567');
  });
});
