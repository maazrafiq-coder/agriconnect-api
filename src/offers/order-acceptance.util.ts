// Milestone 3A - rules for the seller-acceptance step of an order, kept free of Prisma and Nest so they
// can be tested on their own. The service turns a "deny" into the matching HTTP exception.
//
//   PENDING  = the buyer's terms are agreed and the order waits for the seller's acceptance
//   accept   -> CONFIRMED (seller only)
//   decline  -> CANCELLED (seller only, reason of at least 5 characters, stock goes back on the listing)
//   withdraw -> CANCELLED (buyer only, handled by the existing status route)

export type AcceptanceAction = 'accept' | 'decline';

export interface AcceptanceInput {
  status: string;
  sellerId: string;
  buyerId: string;
  sellerAcceptedAt?: Date | null;
}

export type AcceptanceDecision =
  | { kind: 'proceed'; to: 'CONFIRMED' | 'CANCELLED' }
  | { kind: 'already'; reason: string } // idempotent repeat: nothing to do, no second notification
  | { kind: 'deny'; code: 'forbidden' | 'bad-request'; message: string };

export const MIN_DECLINE_REASON = 5;

export function decideAcceptance(order: AcceptanceInput, actorId: string, action: AcceptanceAction, reason?: string): AcceptanceDecision {
  if (order.sellerId !== actorId) {
    return { kind: 'deny', code: 'forbidden', message: order.buyerId === actorId ? 'Only the seller can accept or decline this order' : 'Access denied' };
  }
  if (action === 'accept' && order.status === 'CONFIRMED' && order.sellerAcceptedAt) {
    return { kind: 'already', reason: 'This order was already accepted' };
  }
  if (action === 'decline' && order.status === 'CANCELLED') {
    return { kind: 'already', reason: 'This order was already declined or cancelled' };
  }
  if (order.status !== 'PENDING') {
    return { kind: 'deny', code: 'bad-request', message: `Only an order that is awaiting acceptance can be ${action === 'accept' ? 'accepted' : 'declined'} (this one is ${order.status.toLowerCase().replace('_', ' ')}).` };
  }
  if (action === 'decline' && (reason ?? '').trim().length < MIN_DECLINE_REASON) {
    return { kind: 'deny', code: 'bad-request', message: `Please give a reason (at least ${MIN_DECLINE_REASON} characters) for declining the order` };
  }
  return { kind: 'proceed', to: action === 'accept' ? 'CONFIRMED' : 'CANCELLED' };
}

// Feature flag stored as a platform setting; anything but the literal "true" means OFF (legacy behaviour).
export const parseAcceptanceFlag = (raw: string | null | undefined): boolean => String(raw ?? '').trim().toLowerCase() === 'true';

// Status an order is created with.
export const initialOrderStatus = (acceptanceRequired: boolean): 'PENDING' | 'CONFIRMED' => (acceptanceRequired ? 'PENDING' : 'CONFIRMED');

// Wording shown to people; the stored enum value stays PENDING.
export const ORDER_STATUS_LABEL: Record<string, string> = { PENDING: 'Awaiting seller acceptance' };
