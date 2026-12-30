// Milestone 4A — status helpers shared by the seller-facing views.
// The laboratory's quotation (and the buyer's answer to it) is commercial information the
// seller must never see, so every quote-related status is collapsed to REQUESTED ("with the
// laboratory") before it leaves the server in a seller view.

export const QUOTE_STATES = ['QUOTED', 'LAB_REJECTED', 'QUOTE_REJECTED', 'QUOTE_EXPIRED'] as const;

export function sellerSafeStatus(status: string): string {
  return (QUOTE_STATES as readonly string[]).includes(status) ? 'REQUESTED' : status;
}

// Seller-visible trail: quote events are dropped; the buyer's approval is shown without detail.
export function sellerSafeEvents<T extends { fromStatus?: string | null; toStatus: string; comment?: string | null; attachments?: any }>(events: T[]): T[] {
  const quote = QUOTE_STATES as readonly string[];
  return events
    .filter((e) => !quote.includes(e.toStatus) && e.toStatus !== 'LAB_REJECTED')
    // Milestone 4B: lab-internal notes (results saved, file attached) are same-status entries; the seller sees
    // them only when explicitly flagged (the buyer's sharing choice).
    .filter((e) => e.fromStatus !== e.toStatus || (e.attachments && (e.attachments as any).visibleToSeller))
    .map((e) => (e.fromStatus && quote.includes(e.fromStatus)
      // the previous status is collapsed too, otherwise "from QUOTED" would reveal the quotation step
      ? { ...e, fromStatus: 'REQUESTED', comment: e.toStatus === 'ASSIGNED' ? 'Test confirmed by the buyer' : null, attachments: null }
      : e));
}

// Until the laboratory submits, results, notes and files are its private draft. The live columns of a request carry
// them from the first save, so anything returned to someone other than the lab or staff goes through here.
export function hideDraftReport<T extends { status: string }>(r: T): T {
  if (r.status === 'COMPLETED') return r;
  const out: any = { ...r };
  for (const k of ['results', 'resultsSavedAt', 'reportData', 'reportUrl', 'reportFileKey', 'reportFileName']) if (k in out) out[k] = null;
  return out;
}
