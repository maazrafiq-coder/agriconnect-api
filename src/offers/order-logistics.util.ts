// Milestone 4 - may this person ask for a warehouse or a transporter against this order, right now?
// Kept free of Prisma and Nest so the rules are unit-tested on their own; the services call it and the
// screens only mirror it. Existing direct (order-less) requests never come through here.

export type LogisticsKind = 'WAREHOUSE' | 'TRANSPORT';

// Only an accepted, still-open order can be moved or stored. An order awaiting the seller's acceptance
// (PENDING), or one that ended (CANCELLED, DISPUTED, COMPLETED, DELIVERED), cannot.
export const LOGISTICS_ORDER_STATUSES = ['CONFIRMED', 'IN_TRANSIT'];

export function isOrderParty(order: { buyerId: string; sellerId: string }, userId: string): boolean {
  return order.buyerId === userId || order.sellerId === userId;
}

// null = allowed. A message = refused (the caller decides Forbidden vs BadRequest; party check comes first).
export function logisticsBlockReason(order: { status?: string | null }, kind: LogisticsKind): string | null {
  const status = order.status;
  if (!status) return null; // tolerate callers that did not load the status; the DB-level rules still apply
  if (LOGISTICS_ORDER_STATUSES.includes(status)) return null;
  const what = kind === 'WAREHOUSE' ? 'a warehouse' : 'transport';
  if (status === 'PENDING') return `You can request ${what} once the seller has accepted this order.`;
  return `You cannot request ${what} for an order that is ${status.toLowerCase().replace('_', ' ')}.`;
}

// The other party on the order, who should hear about the request.
export function counterpartyOf(order: { buyerId: string; sellerId: string }, userId: string): string | null {
  if (order.buyerId === userId) return order.sellerId;
  if (order.sellerId === userId) return order.buyerId;
  return null;
}

// Booking statuses that occupy the order's single warehouse slot (mirrors the partial unique index).
export const LIVE_BOOKING_STATUSES = ['REQUESTED', 'ACCEPTED', 'ACTIVE'];
