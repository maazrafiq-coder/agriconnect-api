// Milestone 3A - the invoice the seller is about to issue, computed from the order alone (nothing is stored).
// Used both by the preview endpoint and by issue(), so what the seller previews is exactly what is created.
import { createHash } from 'crypto';
import { PaymentTerms, computeSchedule, contextFromOrder, finalDueDate, normalizePaymentTerms, ScheduleItem } from './terms/payment-terms';

const money = (n: number) => `₨${Number(n).toLocaleString()}`;

export interface DraftOrder {
  id: string; totalAmount: any; unitPrice?: any; quantity?: number | null;
  paymentTermsSnapshot?: any; platformFeePct: any; platformFee: any; netSellerAmount: any;
  offer: { quantity: number; product: { name: string; unit: string } };
  statusHistory?: any[];
  [k: string]: any;
}

export function buildInvoiceDraft(order: DraftOrder, issuedAt: Date) {
  const raw = order.paymentTermsSnapshot;
  const snapshot: PaymentTerms | null = raw == null ? null : normalizePaymentTerms(raw);
  const total = Number(order.totalAmount);
  const unitPrice = Number(order.unitPrice ?? (order.quantity ? total / order.quantity : 0));
  const quantity = order.quantity ?? order.offer.quantity;
  const schedule: ScheduleItem[] = computeSchedule(snapshot, total, contextFromOrder(order as any, issuedAt));
  return {
    orderAmount: total, unitPrice, quantity,
    itemDescription: `${order.offer.product.name} - ${quantity} ${order.offer.product.unit} @ ${money(unitPrice)}`,
    platformFeePct: order.platformFeePct, platformFee: order.platformFee, sellerNet: order.netSellerAmount,
    paymentTermsSnapshot: snapshot, schedule, dueDate: finalDueDate(schedule),
  };
}

// Fingerprint of what the seller reviewed. If the order changes between preview and confirm the token no
// longer matches and nothing is issued. Dates are left out on purpose: they move with the clock.
export function invoicePreviewToken(orderId: string, d: { orderAmount: number; unitPrice: number; quantity: number; paymentTermsSnapshot: any }, nextVersion: number): string {
  const body = JSON.stringify([orderId, d.orderAmount, d.unitPrice, d.quantity, d.paymentTermsSnapshot ?? null, nextVersion]);
  return createHash('sha256').update(body).digest('hex').slice(0, 32);
}
