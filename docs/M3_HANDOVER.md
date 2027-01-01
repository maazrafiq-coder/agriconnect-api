# AgriConnect – Milestone 3 Handover: Buyer test request → seller confirmation → laboratory

## Architecture (unchanged)
NestJS 10 / Prisma 5 / PostgreSQL; React 18 / Vite 5. Builds on M1, M2A/B and M6A (crop/metric catalogue and lab services).

## Completed milestone
M3 – steps 1–3 of the testing workflow. Lab quotation, pricing visibility rules for the buyer, lab confirmation, results and the full lab-side audit trail are M4A/M4B.

## Workflow
1. Buyer opens a listing → "Request lab test" → picks crop, product stage, a laboratory that offers it, the metrics to test, proposed sample location and date/time, optional notes. Metrics come from the lab's configured services; **no prices are shown**.
2. Request is created as **AWAITING_SELLER** (reference TST-YYYY-NNNNNN), linked to the listing, seller, buyer and laboratory. The seller is notified. The laboratory cannot see it.
3. Seller (Seller Portal → Testing) sees product, buyer, metrics, proposed location/time and either **confirms** (must tick that the product is available; may propose another location/time, a sampling quantity and a note) or **declines** (reason required).
   - Confirm → status **REQUESTED**, request is forwarded to the laboratory, buyer and laboratory are notified.
   - Decline → **SELLER_REJECTED**, buyer notified with the reason, laboratory never sees it.
4. Buyer may cancel while still awaiting the seller. A request can be answered once only (concurrency-safe guarded update).

## Audit trail
New append-only `testing_status_events` (who, role, when, from→to, comment). Written on create, seller accept/reject, buyer cancel, lab status changes and report submission. Buyer sees the whole trail (Buyer Portal → Testing → "Show status history"); the laboratory sees it only from the moment it was forwarded; admin sees all. Existing requests are back-filled with one "Existing request" entry. Audit-log entries are also recorded.

## Price confidentiality (important)
- Seller views are built from an explicit allow-list; no fee, paymentStatus, quotation or report fields.
- **Pre-existing leak fixed:** `GET /orders/:id` returned each linked testing request in full (including the lab fee) to the seller. The seller now receives an allow-listed view; the buyer is unchanged.
- Lab indicative prices (M6A) are never returned by `product-options`.

## Files
Backend: `prisma/schema.prisma`, `prisma/migrations/20261209100000_m3_seller_confirmed_testing/migration.sql`, `src/testing/testing-flow.service.ts` (new), `testing.controller.ts`, `testing.module.ts`, `testing.service.ts`, `src/offers/offers.service.ts`, `src/notifications/destinations.ts`, specs `testing-flow.spec.ts`, `order-testing-privacy.spec.ts`, `docs/PERMISSIONS_MATRIX.md`.
Frontend: `components/testing/ProductTestRequestFlow.jsx`, `TestRequestTimeline.jsx`, `components/seller/SellerTestingTab.jsx`, `pages/ProductDetailPage.jsx`, `pages/SellerDashboard.jsx`, `pages/BuyerDashboard.jsx`, `lib/api.js`, `lib/adapters.js`, `components/ui/statusColors.js`, tests.

## Database changes
Enum `TestingStatus` + `AWAITING_SELLER`, `SELLER_REJECTED`; new nullable columns on `testing_requests` (sellerId, cropId, stageName, requestedMetrics, productSnapshot, proposedLocation, proposedDate, sellerRespondedAt, sellerAvailableQty, sellerNote, sellerRejectReason, forwardedAt); new table `testing_status_events`; index on (sellerId,status). Additive, re-runnable. Verified on PostgreSQL 16: runs twice, history back-fill inserted once, enum values added. **Run the SQL file with plain `psql -f` (not inside a single transaction block).** If you use `db push`, still run it once for the back-fill.

## API changes (additive)
`GET /testing/product-options/:productId?cropId&stageId`; `POST /testing/requests/for-product` (Idempotency-Key supported); `POST /testing/requests/:id/cancel`; `GET /testing/requests/:id/history`; `GET /testing/seller/requests[/:id]`; `POST /testing/seller/requests/:id/accept|reject`. Lab request lists now exclude pre-lab statuses. Existing endpoints and payloads otherwise unchanged.

## Env vars
None.

## Tests
- Backend: tsc and nest build clean. 717 passed / 18 failed / 1 skipped. The 18 are the pre-existing route-ordering e2e failures (baseline 690 pass / 18 fail). 27 new tests pass.
- Frontend: build and lint clean. 224 passed / 2 failed (same pre-existing stale marketplace-filter tests; baseline 219/2). 5 new tests pass.
- Not run: real Prisma client against a live DB (sandbox limitation; service logic tested with in-memory fakes, SQL verified separately on Postgres).

## Known issues / notes
- The legacy `POST /testing/requests` (direct to lab, from the Testing page) still exists unchanged and skips the seller step. Product pages now use the new flow; the legacy route is retired/unified in M5.
- New-flow requests store fee = 0 until the lab quotation (M4A) replaces the old formula; existing lab UI may show ₨0 for them until M4A/M5.
- Seller deep links open the Testing tab but do not highlight the row.
- Pre-existing failures above (stale marketplace tests: M7).

## Next milestone
M4A – lab confirmation and quotation (price per test, total, validity), buyer approval. Not started; awaiting approval.

## Decisions to preserve
- Lab sees a request only after seller confirmation. Seller sees no price data anywhere.
- History is append-only; catalogue edits never rewrite requests (metrics are snapshotted).
- Maund = 40 kg default; buyer can opt to share results with the seller (M4B).
