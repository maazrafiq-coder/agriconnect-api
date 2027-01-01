// Milestone 5 - the order activity trail, built ONLY from records that already carry a real timestamp
// (the order, its status history, invoices, payment proof, warehouse bookings, transport request, lab tests
// and the audit log). Nothing is invented: an entry exists only because a record says it happened, and it
// shows that record's own date and time. Pure (no Prisma, no Nest) so the rules are tested on their own.
//
//   outcome COMPLETED = it happened and is settled
//           PENDING   = it was requested/submitted and is still waiting for the other side
//           REJECTED  = it was declined, cancelled, voided or sent back
// Never included, for anyone: platform fee, seller settlement, quotations and lab pricing, amounts.
import { sellerSafeEvents } from '../testing/testing-status.util';

export type Viewer = 'BUYER' | 'SELLER' | 'ADMIN';
export type Outcome = 'COMPLETED' | 'PENDING' | 'REJECTED';
export type Area = 'order' | 'invoice' | 'payment' | 'warehouse' | 'transport' | 'lab';
export interface ActivityEvent { id: string; at: string; area: Area; title: string; detail?: string; actor?: string; outcome: Outcome }

export interface ActivityInput {
  order: any; // createdAt, status, buyerConfirmedAt, sellerAcceptedAt, sellerDeclinedAt, sellerDeclineReason, completedAt
  statusHistory?: any[];
  invoices?: any[]; // each may carry evidence[]
  bookings?: any[]; // each may carry goodsReceiptNote, receipt
  transport?: any | null;
  tests?: any[]; // each carries statusEvents[]
  audit?: any[]; // audit_logs rows for this order's invoices: { action, entityId, createdAt, details }
  viewer: Viewer;
  viewerId?: string;
}

const iso = (d: any): string | null => { if (!d) return null; const t = new Date(d); return Number.isNaN(t.getTime()) ? null : t.toISOString(); };
const near = (a: string, b: string, ms = 5000) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) <= ms;
const label = (s: string) => String(s || '').replace(/_/g, ' ').toLowerCase().replace(/^./, c => c.toUpperCase());

const TEST_TITLE: Record<string, [string, Outcome]> = {
  AWAITING_SELLER: ['Lab test awaiting seller confirmation', 'PENDING'],
  SELLER_REJECTED: ['Seller declined the lab test', 'REJECTED'],
  REQUESTED: ['Lab test requested', 'PENDING'],
  QUOTED: ['Laboratory sent a quotation', 'PENDING'],
  LAB_REJECTED: ['Laboratory declined the test', 'REJECTED'],
  QUOTE_REJECTED: ['Quotation declined', 'REJECTED'],
  QUOTE_EXPIRED: ['Quotation expired', 'REJECTED'],
  ASSIGNED: ['Lab test confirmed', 'COMPLETED'],
  SAMPLE_COLLECTED: ['Sample collected', 'COMPLETED'],
  IN_PROGRESS: ['Laboratory testing started', 'COMPLETED'],
  COMPLETED: ['Lab test completed', 'COMPLETED'],
  CANCELLED: ['Lab test cancelled', 'REJECTED'],
};

export function buildOrderActivity(input: ActivityInput): ActivityEvent[] {
  const { order, viewer } = input;
  const out: ActivityEvent[] = [];
  const push = (e: Omit<ActivityEvent, 'at'> & { at: any }) => { const at = iso(e.at); if (at) out.push({ ...e, at }); };

  // ── the order itself ───────────────────────────────────────────────────────
  const awaiting = order.status === 'PENDING';
  push({ id: 'order-created', at: order.createdAt, area: 'order', title: 'Order created', actor: 'Buyer',
    detail: awaiting ? 'Waiting for the seller to accept' : undefined, outcome: awaiting ? 'PENDING' : 'COMPLETED' });
  push({ id: 'order-buyer-confirmed', at: order.buyerConfirmedAt, area: 'order', title: 'Buyer confirmed the order', actor: 'Buyer', outcome: 'COMPLETED' });
  push({ id: 'order-accepted', at: order.sellerAcceptedAt, area: 'order', title: 'Seller accepted the order', actor: 'Seller', outcome: 'COMPLETED' });
  push({ id: 'order-declined', at: order.sellerDeclinedAt, area: 'order', title: 'Seller declined the order', actor: 'Seller',
    detail: order.sellerDeclineReason || undefined, outcome: 'REJECTED' });

  const history = [...(input.statusHistory || [])].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
  const preAcceptance = !order.buyerConfirmedAt && !order.sellerAcceptedAt;
  history.forEach((h, i) => {
    const latest = i === history.length - 1;
    const note = h.note || undefined;
    switch (h.status) {
      case 'CONFIRMED': if (preAcceptance) push({ id: `hist-${h.id ?? i}`, at: h.createdAt, area: 'order', title: 'Order confirmed', outcome: 'COMPLETED' }); break;
      case 'IN_TRANSIT': push({ id: `hist-${h.id ?? i}`, at: h.createdAt, area: 'order', title: 'Order in transit', actor: 'Seller', detail: note, outcome: 'COMPLETED' }); break;
      case 'DELIVERED': push({ id: `hist-${h.id ?? i}`, at: h.createdAt, area: 'order', title: 'Buyer confirmed delivery', actor: 'Buyer', detail: note, outcome: 'COMPLETED' }); break;
      case 'COMPLETED': push({ id: `hist-${h.id ?? i}`, at: h.createdAt, area: 'order', title: 'Order completed', detail: note, outcome: 'COMPLETED' }); break;
      case 'CANCELLED': push({ id: `hist-${h.id ?? i}`, at: h.createdAt, area: 'order', title: 'Order cancelled', detail: note, outcome: 'REJECTED' }); break;
      case 'DISPUTED': push({ id: `hist-${h.id ?? i}`, at: h.createdAt, area: 'order', title: 'Dispute raised', detail: note,
        outcome: latest && order.status === 'DISPUTED' ? 'PENDING' : 'COMPLETED' }); break;
      default: break; // PENDING and anything else is covered by the entries above
    }
  });

  // ── invoices and payment ───────────────────────────────────────────────────
  const submittedFromAudit: Record<string, string[]> = {};
  for (const a of input.audit || []) {
    const inv = (input.invoices || []).find(i => i.id === a.entityId);
    if (!inv) continue;
    if (a.action === 'seller_invoice_payment_submitted') {
      (submittedFromAudit[inv.id] ||= []).push(iso(a.createdAt) as string);
      push({ id: `audit-${a.id ?? a.createdAt}`, at: a.createdAt, area: 'payment', title: 'Buyer submitted payment', actor: 'Buyer',
        detail: [inv.invoiceNumber, a.details?.reference ? `reference ${a.details.reference}` : ''].filter(Boolean).join(' · '),
        outcome: inv.status === 'PAYMENT_SUBMITTED' && inv.paymentSubmittedAt && near(iso(inv.paymentSubmittedAt)!, iso(a.createdAt)!) ? 'PENDING' : 'COMPLETED' });
    } else if (a.action === 'seller_invoice_payment_rejected') {
      push({ id: `audit-${a.id ?? a.createdAt}`, at: a.createdAt, area: 'payment', title: 'Seller reported payment not received', actor: 'Seller',
        detail: [inv.invoiceNumber, a.details?.reason].filter(Boolean).join(' · '), outcome: 'REJECTED' });
    }
  }
  for (const inv of input.invoices || []) {
    push({ id: `inv-${inv.id}-issued`, at: inv.issuedAt, area: 'invoice', title: 'Invoice issued', actor: 'Seller', detail: inv.invoiceNumber, outcome: 'COMPLETED' });
    // an invoice whose submission is not in the audit log (older record) still shows its own timestamp
    const sub = iso(inv.paymentSubmittedAt);
    if (sub && !(submittedFromAudit[inv.id] || []).some(t => near(t, sub))) {
      push({ id: `inv-${inv.id}-submitted`, at: sub, area: 'payment', title: 'Buyer submitted payment', actor: 'Buyer', detail: inv.invoiceNumber,
        outcome: inv.status === 'PAYMENT_SUBMITTED' ? 'PENDING' : 'COMPLETED' });
    }
    push({ id: `inv-${inv.id}-confirmed`, at: inv.paymentConfirmedAt, area: 'payment', title: 'Seller confirmed receipt of payment', actor: 'Seller', detail: inv.invoiceNumber, outcome: 'COMPLETED' });
    push({ id: `inv-${inv.id}-void`, at: inv.voidedAt, area: 'invoice', title: 'Invoice voided', detail: [inv.invoiceNumber, inv.voidReason].filter(Boolean).join(' · '), outcome: 'REJECTED' });

    // proof of payment: the seller may see it only once payment has been submitted (same rule as the files)
    const proofVisible = viewer !== 'SELLER' || ['PAYMENT_SUBMITTED', 'PAYMENT_CONFIRMED'].includes(inv.status);
    if (proofVisible) {
      const rows = [...(inv.evidence || [])].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
      const groups: any[][] = [];
      for (const r of rows) {
        const g = groups[groups.length - 1];
        if (g && near(iso(g[0].createdAt)!, iso(r.createdAt)!, 60000)) g.push(r); else groups.push([r]);
      }
      groups.forEach((g, i) => push({ id: `inv-${inv.id}-proof-${i}`, at: g[0].createdAt, area: 'payment', title: 'Buyer uploaded proof of payment', actor: 'Buyer',
        detail: `${g.length} file${g.length > 1 ? 's' : ''}${g.every(x => x.removedAt) ? ' (since removed)' : ''}`, outcome: 'COMPLETED' }));
    }
  }

  // ── warehouse ──────────────────────────────────────────────────────────────
  for (const b of input.bookings || []) {
    const ref = b.bookingReference || (b.bookingSeq != null ? `WHB-${b.bookingSeq}` : 'Booking');
    const wh = b.warehouse?.name ? ` · ${b.warehouse.name}` : '';
    const id = `wh-${b.id}`;
    push({ id: `${id}-requested`, at: b.createdAt, area: 'warehouse', title: 'Warehouse requested', actor: 'Buyer or seller', detail: `${ref}${wh}`,
      outcome: b.status === 'REQUESTED' ? 'PENDING' : 'COMPLETED' });
    push({ id: `${id}-accepted`, at: b.acceptedAt, area: 'warehouse', title: 'Warehouse confirmed', actor: 'Warehouse', detail: `${ref}${wh}`, outcome: 'COMPLETED' });
    push({ id: `${id}-rejected`, at: b.rejectedAt, area: 'warehouse', title: 'Warehouse declined the booking', actor: 'Warehouse', detail: [ref, b.rejectionReason].filter(Boolean).join(' · '), outcome: 'REJECTED' });
    push({ id: `${id}-cancelled`, at: b.cancelledAt, area: 'warehouse', title: 'Warehouse booking cancelled', detail: [ref, b.cancelReason].filter(Boolean).join(' · '), outcome: 'REJECTED' });
    push({ id: `${id}-grn`, at: b.goodsReceiptNote?.receivedAt, area: 'warehouse', title: 'Goods received at the warehouse', actor: 'Warehouse', detail: b.goodsReceiptNote?.grnNumber || ref, outcome: 'COMPLETED' });
    push({ id: `${id}-receipt`, at: b.receipt?.createdAt, area: 'warehouse', title: 'Warehouse receipt issued', actor: 'Warehouse', detail: b.receipt?.receiptNumber || ref, outcome: 'COMPLETED' });
    push({ id: `${id}-completed`, at: b.completedAt, area: 'warehouse', title: 'Warehouse booking completed', detail: ref, outcome: 'COMPLETED' });
  }

  // ── transport ──────────────────────────────────────────────────────────────
  const t = input.transport;
  if (t) {
    const ref = t.requestNumber || 'Transport request';
    const waiting = ['REQUESTED', 'QUOTED'].includes(t.status);
    push({ id: 'tr-requested', at: t.createdAt, area: 'transport', title: 'Transport requested', actor: 'Buyer or seller', detail: ref,
      outcome: t.status === 'CANCELLED' ? 'REJECTED' : waiting ? 'PENDING' : 'COMPLETED' });
    push({ id: 'tr-quoted', at: t.quotedAt, area: 'transport', title: 'Transporter sent a quote', actor: 'Transporter', detail: ref, outcome: 'COMPLETED' });
    push({ id: 'tr-confirmed', at: t.orderConfirmedAt, area: 'transport', title: 'Transport confirmed', actor: 'Transporter', detail: t.orderNumber || ref, outcome: 'COMPLETED' });
    push({ id: 'tr-pickup', at: t.pickedUpAt, area: 'transport', title: 'Goods picked up', actor: 'Transporter', detail: ref, outcome: 'COMPLETED' });
    push({ id: 'tr-delivered', at: t.deliveredAt, area: 'transport', title: 'Transport delivered the goods', actor: 'Transporter', detail: ref, outcome: 'COMPLETED' });
    push({ id: 'tr-ack', at: t.acknowledgedAt, area: 'transport', title: 'Delivery acknowledged', detail: ref, outcome: 'COMPLETED' });
  }

  // ── laboratory ─────────────────────────────────────────────────────────────
  for (const test of input.tests || []) {
    // the seller never sees quotations or lab pricing: their view uses the same filter as the test trail itself
    if (viewer === 'SELLER' && test.status === 'AWAITING_SELLER' && test.sellerId !== input.viewerId) continue;
    const ref = test.requestNumber || 'Lab test';
    let events: any[] = [...(test.statusEvents || [])].sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
    if (viewer === 'SELLER') events = sellerSafeEvents(events);
    const last = events.length ? events[events.length - 1] : null;
    if (!events.length) {
      push({ id: `lab-${test.id}-requested`, at: test.createdAt, area: 'lab', title: 'Lab test requested', actor: 'Buyer', detail: ref, outcome: 'PENDING' });
      continue;
    }
    events.forEach((e, i) => {
      const [title, base] = TEST_TITLE[e.toStatus] || [label(e.toStatus), 'COMPLETED' as Outcome];
      // an entry stays PENDING only while it is the test's current step
      const outcome: Outcome = base === 'PENDING' && e !== last ? 'COMPLETED' : base;
      push({ id: `lab-${test.id}-${e.id ?? i}`, at: e.createdAt, area: 'lab', title, actor: e.actorRole ? label(e.actorRole) : undefined, detail: ref, outcome });
    });
  }

  // chronological; equal timestamps keep a stable, readable order
  const rank = (e: ActivityEvent) => out.indexOf(e);
  return out.sort((a, b) => (+new Date(a.at) - +new Date(b.at)) || (rank(a) - rank(b)));
}
