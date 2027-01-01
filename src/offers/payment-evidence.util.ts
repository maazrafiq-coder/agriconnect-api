// Milestone 3B - who may attach, see and remove proof of payment, kept free of Prisma and Nest so the
// rules can be tested on their own. The server is the authority; the screens only mirror these rules.
//
//   buyer  attaches proof while the invoice is open (ISSUED) or waiting for the seller (PAYMENT_SUBMITTED)
//   seller sees it once the buyer has submitted the payment (never before: a half-finished upload is not a claim)
//   admin / moderator can always see it
//   removal: only the uploader, only while the invoice is ISSUED (before submission, or after the seller
//            sent a payment back), so evidence the seller is reviewing or has relied on cannot vanish.

export type Party = 'BUYER' | 'SELLER' | 'ADMIN' | null;

export const MAX_EVIDENCE_FILES_PER_REQUEST = 5;
export const MAX_EVIDENCE_FILES_PER_INVOICE = 10;
export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;

export const partyOf = (inv: { sellerId: string; buyerId: string }, userId: string, role?: string): Party =>
  inv.buyerId === userId ? 'BUYER' : inv.sellerId === userId ? 'SELLER' : role === 'ADMIN' || role === 'MODERATOR' ? 'ADMIN' : null;

export const canUploadEvidence = (party: Party, status: string) => party === 'BUYER' && ['ISSUED', 'PAYMENT_SUBMITTED'].includes(status);

export const canViewEvidence = (party: Party, status: string) =>
  party === 'BUYER' || party === 'ADMIN' || (party === 'SELLER' && ['PAYMENT_SUBMITTED', 'PAYMENT_CONFIRMED'].includes(status));

export const canRemoveEvidence = (party: Party, status: string, uploadedById: string, actorId: string) =>
  party === 'BUYER' && uploadedById === actorId && status === 'ISSUED';

// A name that is safe to show and store: no folders, no control characters, bounded length.
export function safeFileName(name: string | undefined | null): string {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex -- deliberately removes control characters
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim();
  return (cleaned || 'payment-proof').slice(0, 120);
}
