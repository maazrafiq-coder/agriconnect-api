// What each party of an order may receive. The rules live here so every order response applies the same ones.

// The other party is identified by name and place only. CNIC, NTN, bank details, street address and map
// location stay private (invoices print the address they need themselves).
export const PARTY_PROFILE_SELECT = { fullName: true, businessName: true, city: true, province: true } as const;

// The platform fee and the seller's net amount are the seller's business: the buyer never receives them.
export function forOrderParty<T>(order: T, viewerId: string): T {
  const o = order as any;
  if (!o || o.sellerId === viewerId) return order;
  const { platformFeePct: _pct, platformFee: _fee, netSellerAmount: _net, ...rest } = o;
  return rest;
}

// A transport price, its terms and its contacts belong to whoever booked it. The other party can still follow the shipment.
export function transportForOrderParty(t: any, viewerId: string) {
  if (!t || t.requesterId === viewerId) return t;
  return {
    id: t.id, requestNumber: t.requestNumber, status: t.status, pickupCity: t.pickupCity, deliveryCity: t.deliveryCity,
    requiredDate: t.requiredDate, estimatedArrival: t.estimatedArrival, pickedUpAt: t.pickedUpAt, deliveredAt: t.deliveredAt,
    provider: t.provider ?? null,
  };
}
