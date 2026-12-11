# AgriConnect — Milestone 1 Handover
Product listing photos + unit display. **Status: delivered, awaiting your review. Milestone 2 has NOT been started.**

## 1. Project context
- Backend: NestJS 10 / Prisma 5 / PostgreSQL (Railway). Frontend: React 18 / Vite 5 / vitest (Vercel). Files in S3-compatible Railway Storage Bucket via `StorageService` + custom multer engine (presigned URLs on read).
- Existing conventions preserved: `@RequireApproved()` on mutating routes, additive SQL migrations (also work with `db push`), notification `destination()` helper, `RequestFlowModal` flows, shared `lib/api.js` + `lib/adapters.js`.
- Branches: none were in the ZIPs (no `.git`). Work is delivered as full project ZIPs; commit onto your existing branch yourself.

## 2. Agreed milestone sequence (approved 2026-12-05)
M1 (done) → M2A conversion engine + admin → M2B buyer unit display/search → **M6A crop/stage/metric catalogue + lab service config (pulled forward)** → M3 buyer request + seller confirmation → M4A lab review/quotation/scheduling → M4B status tracking/audit trail/results → M5 portal & UI fixes → M6B lab-added metrics + admin approval → M7 marketplace stage filter/search → M8 notifications centre.

## 3. Decisions to preserve
- Default **Maund = 40 kg**, editable by admin (M2). Never hardcode conversion factors in code.
- Lab quotation replaces the old fee formula; existing requests keep their stored `fee`.
- Buyer can **share** test results with the seller (opt-in); seller is notified of completion but sees report contents only if shared.
- Seller APIs must never carry testing price fields (enforce in backend response shapes).
- Product photos: JPG/PNG/WebP, ≤5 MB each, max 10 per listing; documents (PDF/JPG/PNG ≤10 MB) are a separate `type='document'` and untouched.
- Unit display goes through `src/lib/units.js` (`formatUnit`: "kg" → "Kg"). Stored unit value is unchanged (`Product.unit` = `Unit.name`).

## 4. Features implemented in M1
**A. Photos**
- Create/edit listing form: multi-photo picker, live previews, remove, replace, "make cover", client validation (type/size/count). Nothing uploads until the seller confirms.
- On confirm: listing saved → removed photos deleted → new photos uploaded in shown order → cover set. If the photo step fails after the listing is saved, **Retry only repeats the unfinished photo steps** (no duplicate listing).
- Seller portal: listing cards show all photos (count badge + thumbnail strip); edit shows every existing photo. Photos & Documents manager now supports **delete** for products too.
- Marketplace card / product detail already showed photos; detail now returns them cover-first.
- Server rules: owner-only, no edits to REMOVED listings, real content type verified from file bytes, images-only for `type=image` (a PDF can no longer be stored as a "photo"), 5 MB/10-photo limits, refused uploads are removed from the bucket, deleting the cover promotes the next photo, bucket object deleted best-effort.

**B. Unit display**
- Quantity, minimum order and rate fields show the chosen unit inside the field (e.g. `₨ 400 | / Kg`, `500 | Kg`), and update dynamically for every unit in the Unit table. Review step: "10,000 Kg at ₨400 / Kg · Minimum Order: 500 Kg".
- Card, detail page, seller cards, offers and orders use the same formatter via the adapters.
- Backend already validated the unit against the active Unit list on create; unchanged.

## 5. Files changed
Backend (`Agri_Backend`): `src/products/products.service.ts` (addMedia rules, removeMedia, cover-first ordering, all seller photos), `products.controller.ts` (DELETE route), `products.module.ts` (WebP allowed), `src/common/storage/s3-multer-storage.ts` (+spec) (per-instance allowed types; reports verified mimetype), NEW `src/products/products-media.spec.ts`, NEW `.env.example`, NEW `tsconfig.json`, `tsconfig.build.json` (see §9).
Frontend (`Agri_Frontend`): NEW `components/seller/ListingPhotos.jsx`, NEW `lib/units.js` (+test), NEW `components/seller/NewListingModal.test.jsx`, NEW `.env.example`; changed `NewListingModal.jsx`, `MediaManager.jsx`, `SellerListingsTab.jsx`, `ProductCard.jsx` (+test), `ProductDetailPage.jsx`, `lib/adapters.js`, `lib/api.js`.

## 6. Database changes
**None.** No migration is needed for M1.

## 7. API changes
- NEW `DELETE /products/media/:mediaId` (approved owner only) → `{message:'Removed'}`.
- `POST /products/:id/media` (existing): now 400 for type ≠ image|document, empty upload, non-image sent as image, image > 5 MB, > 10 photos, or removed listing. Accepts WebP. Response shape unchanged.
- `GET /products/my` now returns **all** image media per listing (was first only), cover first. `GET /products/:id` media ordered cover first.
- Frontend `apiUploadProductMedia` now goes through `apiFetch` (token refresh); new `apiDeleteProductMedia`.

## 8. Environment variables
None new. `.env.example` files added for reference (S3 variables already in use).

## 9. Testing report (sandbox; Prisma engine unavailable → unit tests use stubs)
| Check | Result |
|---|---|
| Backend `nest build` | pass |
| Backend `tsc --noEmit` | pass |
| Backend lint | 0 errors (18 pre-existing warnings) |
| Backend jest | **626 passed, 18 failed, 1 skipped** |
| Frontend `vite build` | pass |
| Frontend lint | 0 errors |
| Frontend vitest | **195 passed, 2 failed** |

Baseline before my changes: backend 612 pass / 18 fail; frontend 184 pass / 2 fail. **No new failures. +14 backend and +11 frontend tests.**
Pre-existing failures (unchanged):
- 18 × `src/__route-audit__/route-ordering.e2e-spec.ts` — needs a real Prisma engine/database.
- 2 × frontend: `marketplaceFilters.test.js` "does not send spec filters…" and `MarketplacePage.hiddenspecs.test.jsx` — the tests assert spec filters are hidden but the page now sends/shows them. Not touched (Milestone 7 area).
Role-based access: owner/other-seller/removed-listing cases unit-tested; permissions-matrix spec passes with the new DELETE route.
NOT run: `test/*.int-spec.ts` (needs real Postgres), real S3 upload, browser/manual UI test. Please test a real photo upload on staging.

## 10. Known issues / limitations
- **The backend ZIP you sent had no `tsconfig.json`/`tsconfig.build.json` (and no Dockerfile).** I recreated standard Nest tsconfigs so it builds. If your repo already has its own, keep yours and discard mine. A Dockerfile is not included (none was supplied).
- Existing photos uploaded before this change are unaffected. Existing listings keep their stored unit names (e.g. "Maunds", "40kg bags").
- Photo order beyond "which is the cover" is not user-reorderable (upload order is kept).
- Uploading photos for a *new* listing happens in a second request after the listing is created (by design, using the existing endpoint).
- Reported by you for M5: Buyer Portal "Testing" tab disappears (reappears only after opening a lab notification) and role label shows Seller — not touched in M1.

## 11. Next: Milestone 2A — conversion engine and admin controls
Add to `Unit`: symbol, dimension (weight…), base-unit flag, factor-to-base (decimal), active flags. Seed Kg (base), Maund = 40 kg, Metric Ton = 1000 kg (+ common agri units, bags as factor of Kg). Central conversion service + admin CRUD with validation (one base per dimension, factor > 0, no circular/inconsistent relations, deactivation rules). Read-time resolution of legacy unit names; no change to `Product.unit`. Then M2B buyer preferred-unit display/search.
