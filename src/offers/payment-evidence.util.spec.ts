import { partyOf, canUploadEvidence, canViewEvidence, canRemoveEvidence, safeFileName } from './payment-evidence.util';

const inv = { sellerId: 's1', buyerId: 'b1' };

describe('payment evidence rules', () => {
  it('identifies the party', () => {
    expect(partyOf(inv, 'b1')).toBe('BUYER');
    expect(partyOf(inv, 's1')).toBe('SELLER');
    expect(partyOf(inv, 'x', 'ADMIN')).toBe('ADMIN');
    expect(partyOf(inv, 'x', 'MODERATOR')).toBe('ADMIN');
    expect(partyOf(inv, 'x', 'BUYER')).toBeNull();
  });
  it('only the buyer uploads, only while open', () => {
    expect(canUploadEvidence('BUYER', 'ISSUED')).toBe(true);
    expect(canUploadEvidence('BUYER', 'PAYMENT_SUBMITTED')).toBe(true);
    expect(canUploadEvidence('BUYER', 'PAYMENT_CONFIRMED')).toBe(false);
    expect(canUploadEvidence('BUYER', 'VOID')).toBe(false);
    expect(canUploadEvidence('SELLER', 'ISSUED')).toBe(false);
    expect(canUploadEvidence('ADMIN', 'ISSUED')).toBe(false);
  });
  it('seller sees proof only after submission', () => {
    expect(canViewEvidence('SELLER', 'ISSUED')).toBe(false);
    expect(canViewEvidence('SELLER', 'PAYMENT_SUBMITTED')).toBe(true);
    expect(canViewEvidence('SELLER', 'PAYMENT_CONFIRMED')).toBe(true);
    expect(canViewEvidence('BUYER', 'ISSUED')).toBe(true);
    expect(canViewEvidence('ADMIN', 'ISSUED')).toBe(true);
    expect(canViewEvidence(null, 'PAYMENT_CONFIRMED')).toBe(false);
  });
  it('removal: uploader buyer, ISSUED only', () => {
    expect(canRemoveEvidence('BUYER', 'ISSUED', 'b1', 'b1')).toBe(true);
    expect(canRemoveEvidence('BUYER', 'PAYMENT_SUBMITTED', 'b1', 'b1')).toBe(false);
    expect(canRemoveEvidence('BUYER', 'ISSUED', 'b1', 'b2')).toBe(false);
    expect(canRemoveEvidence('SELLER', 'ISSUED', 'b1', 's1')).toBe(false);
    expect(canRemoveEvidence('ADMIN', 'ISSUED', 'b1', 'a1')).toBe(false);
  });
  it('sanitises file names', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('C:\\x\\proof<1>.png')).toBe('proof1.png');
    expect(safeFileName('pro\u0000of\u001f\u007f.png')).toBe('proof.png');
    expect(safeFileName('')).toBe('payment-proof');
    expect(safeFileName(undefined)).toBe('payment-proof');
    expect(safeFileName('a'.repeat(300)).length).toBe(120);
  });
});
