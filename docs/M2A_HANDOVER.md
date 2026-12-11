# AgriConnect — Milestone 2A Handover (cumulative: includes M1)
Unit conversion engine + admin control. **Status: delivered, awaiting your review. M2B has NOT been started.**

## 1. Project context
- Backend NestJS 10 / Prisma 5 / PostgreSQL (Railway). Frontend React 18 / Vite 5 / vitest (Vercel). Files in an S3-compatible bucket.
- Your own `tsconfig.json`, `tsconfig.build.json`, `tsconfig.strict.json`, `Dockerfile`, `docker-compose*.yml` (received after M1) are now included **unchanged** in the backend ZIP; the stand-ins I created in M1 are gone. Build verified with them.
- No `.git` in the ZIPs; commit onto your existing branch yourself.

## 2. Sequence (approved)
M1 ✔ → **M2A ✔** → M2B buyer unit display/search → M6A crop/stage/metric catalogue → M3 → M4A → M4B → M5 → M6B → M7 → M8.

## 3. Decisions to preserve
- Default **Maund = 40 kg**, stored as data and admin-editable. No factor is hardcoded in code; tests use the stored values.
- Model: every convertible unit stores ONE number, `factorToBase` (base units in one of it; base = 1). All conversions go through the base: `qtyTo = qty × f(from) ÷ f(to)`, price per unit is the inverse. Circular/inconsistent relationships are impossible by construction; the admin "relationship" form (1 X = n Y) is converted to the factor through Y's factor.
- One base per dimension (e.g. WEIGHT → Kg), enforced by a DB partial unique index + service checks. Units convert only within a dimension. A unit with no dimension/factor (e.g. Bales) is simply "not convertible".
- `Product.unit` is unchanged (still the unit NAME). Conversion is resolved at read time by name (case-insensitive; category-specific unit preferred over global). A listing in a deactivated unit still converts.
- Seller dropdown = active + `sellerSelectable`; buyer display/search units = active + `buyerSelectable` + convertible. Deactivation is the master switch.
- A unit used by listings cannot be renamed (409). The base unit's factor is fixed at 1; switch base with "Make base" (re-expresses all factors in one transaction; conversions between units are unchanged).
- Every admin unit change writes an audit-log row (UNIT_CREATED / UNIT_UPDATED / UNIT_BASE_CHANGED / UNIT_DEACTIVATED / UNIT_REACTIVATED).
- Existing "Tons" is treated as metric tons (1,000 kg).
- Display: `src/lib/units.js` (`formatUnit` etc.) from M1 remains the display formatter.

## 4. Features
**Admin (Settings → Units):** each unit card shows symbol, "1 Maunds = 40 Kg", Base badge, Sellers/Buyers availability, listing count. Add/Edit unit with symbol, dimension (existing or new), "1 [unit] = [n] [related unit]" with live preview, base-unit option for a new dimension, seller/buyer availability checkboxes. "Make base" action. Conversion-check tool. Server errors (second base, circular, invalid factor) show inside the dialog. Retryable load error.
**Backend engine:** `unit-conversion.util.ts` (pure maths + validation), `UnitsService.convert / convertListing / resolve` ready for M2B.

## 5. Files changed (since M1)
Backend: NEW `src/catalog/unit-conversion.util.ts` (+`.spec.ts`), NEW `src/catalog/units.service.spec.ts`, NEW migration `prisma/migrations/20261205100000_m2a_unit_conversion/migration.sql`; changed `prisma/schema.prisma` (Unit), `prisma/seed.ts`, `src/catalog/catalog.service.ts`, `catalog.controller.ts`, `src/__route-audit__/public-routes.spec.ts`, `docs/PERMISSIONS_MATRIX.md`. Docs: `docs/M2A_HANDOVER.md`.
Frontend: rewritten `components/admin/UnitsPanel.jsx` (+NEW `UnitsPanel.test.jsx`); changed `lib/api.js` (`apiGetBuyerUnits`, `apiConvertUnits`, `apiAdminMakeBaseUnit`, `apiAdminCreateUnit` now passes all fields), `lib/units.js` (+tests: `describeConversion`, `convertBetween`, `fmtFactor`, `isConvertibleUnit`).

## 6. Database changes (migration `20261205100000_m2a_unit_conversion`, additive, re-runnable)
`units` gains `symbol`, `dimension`, `isBase`, `factorToBase DECIMAL(24,10)`, `sellerSelectable`, `buyerSelectable`; index on `dimension`; **partial unique index** `units_one_base_per_dimension`; CHECKs `units_factor_positive`, `units_base_is_one`, `units_factor_needs_dimension`. Back-fill (only rows with `dimension IS NULL`, so admin edits are never overwritten): kg → base 1; Tons → 1000; Maunds → 40; "40kg bags" → 40; "50kg bags" → 50; adds global **Quintal = 100 kg** if missing; ensures a global kg exists. **Bales is left unconfigured** (set its weight in Admin). `prisma/seed.ts` seeds the same for fresh databases.
If you use `db push` (no migrate), run the migration SQL once by hand: it also creates the index/CHECKs that `db push` cannot.

## 7. API
- NEW `GET /units/buyer?category=` (public) — active, buyer-selectable, convertible units.
- NEW `GET /units/convert?value=&from=&to=&category=` (public) → `{result, from, to, priceMultiplier}`; 404 unknown/inactive target, 400 not convertible / different dimension.
- NEW `PATCH /units/admin/:id/make-base` (ADMIN).
- `POST /units/admin` and `PATCH /units/admin/:id` (ADMIN) accept: `symbol, dimension, isBase, factorToBase | (relativeToUnitId + relativeQuantity), sellerSelectable, buyerSelectable`. Errors: 400 invalid/zero/negative factor, no base for dimension, dimension mismatch, self-reference, unconfigured relative; 409 duplicate name, second base, rename of unit in use, deactivating a base others depend on.
- `GET /units` (seller dropdown) now also requires `sellerSelectable`; `GET /units/admin/all` adds `productCount`. Unit responses add the new fields; `factorToBase` is returned as a number. Existing fields/contracts unchanged.

## 8. Environment variables
None.

## 9. Testing report
| Check | Result |
|---|---|
| Backend `tsc --noEmit`, `nest build` (with your tsconfig) | pass |
| Backend lint | 0 errors (18 pre-existing warnings) |
| Backend jest | **652 passed, 18 failed, 1 skipped** |
| Frontend `vite build`, lint | pass, 0 errors |
| Frontend vitest | **208 passed, 2 failed** |
| **Migration on real PostgreSQL 16** | full chain `0_init`→M2A applies; back-fill on pre-existing units correct; re-run is a no-op that keeps an admin-edited Maund (37.3242); DB rejects a 2nd base, factor 0, factor without dimension |
Baseline at end of M1: backend 626 pass / 18 fail; frontend 195 pass / 2 fail. **No new failures; +26 backend, +13 frontend tests.**
Pre-existing failures (unchanged): 18 × `route-ordering.e2e-spec.ts` (needs Prisma engine + DB); 2 × frontend marketplace-filter tests (out-of-date assertions; M7 area).
Role access: all new admin routes `@Roles('ADMIN')`; permissions-matrix and public-route allow-list specs pass (2 new public GETs registered).
NOT run: Prisma-client calls against a real database (the Prisma engine can't be downloaded in the sandbox, so `UnitsService` is tested with an in-memory fake; the SQL it relies on was verified directly), `test/*.int-spec.ts`, browser/manual UI test. Please run the checklist in the deployment guide on staging.

## 10. Known issues / limits
- Factors are stored to 10 decimal places; re-basing rounds to 10 dp (e.g. Kg becomes 0.025 when Maund is base).
- Changing a unit's factor changes how existing listings are *displayed* in converted units (by design — conversion is computed at read time); stored quantities/prices/orders in the seller's unit are untouched.
- "Seer" and other regional units were not pre-seeded (their definition varies); add them in Admin.
- M5 reproduction (confirmed by you): Buyer Testing tab disappears until a lab notification is opened; role label shows Seller. Not touched.

## 11. Next: Milestone 2B — buyer display & search in preferred unit
Buyer picks a preferred unit (from `/units/buyer`, remembered per user); marketplace cards, product detail and comparison show converted quantity, price per unit and minimum order prominently with the seller's original unit/price shown less prominently; search/filter by quantity and price in the chosen unit (server-side, using `UnitsService.convertListing`/factors); graceful display when a listing's unit isn't convertible.
