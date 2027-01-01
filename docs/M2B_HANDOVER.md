# AgriConnect – Milestone 2B Handover: Buyer display & search in preferred unit

## Architecture (unchanged)
NestJS 10 / Prisma 5 / PostgreSQL backend; React 18 / Vite 5 frontend. Builds on M1 (photos/units) and M2A (unit conversion model).

## Completed milestone
M2B – buyers can view and search the marketplace in a unit of their choice (e.g. Maunds) while the seller's listing stays untouched.

## Features
- Unit selector in Marketplace filters ("Show quantities and prices in"), choice remembered in the browser; stale choice is reset automatically.
- Cards and product detail show converted price, quantity and minimum order prominently; seller's own figures shown as "Seller lists: …".
- Price (min/max) and new Minimum-quantity filters are interpreted in the chosen unit and applied in the database, so pagination stays correct.
- "Price: low to high/high to low" ranks by price per chosen unit (Rs 400/Kg vs Rs 16,000/Maund compare equal). Listings that cannot be converted are shown last.
- Example: 10,000 Kg @ Rs 400, min order 100 Kg → 250 Maunds @ Rs 16,000, min order 2.5 Maunds (Maund = 40 Kg).

## Files
Backend: `src/catalog/unit-index.ts` (new), `src/catalog/unit-index.spec.ts` (new), `src/products/products.service.ts`, `products.controller.ts`, `dto/product.dto.ts`, `products-unit-display.spec.ts` (new).
Frontend: `lib/marketplaceFilters.js`, `lib/api.js`, `lib/adapters.js`, `lib/units.js`, `pages/MarketplacePage.jsx`, `pages/ProductDetailPage.jsx`, `components/ProductCard.jsx` and tests.

## Database changes
None. No migration needed.

## API changes (all additive, backwards compatible)
- `GET /products?displayUnit=<name>&minQty=<n>`: each item gains `converted {unit, symbol, sameUnit, quantity, minOrder, price}` (null if not convertible); `meta.displayUnit`. `minPrice/maxPrice` then mean per display unit. Unknown/unavailable unit → 400.
- `GET /products/:id?displayUnit=<name>`: adds `converted`.
- Without `displayUnit`, behaviour is exactly as before (minQty then filters raw quantity).
- Display units come from `GET /units/buyer` (active, buyer-selectable, convertible).

## Env vars
None new.

## Tests
- Backend: tsc and nest build clean. 672 passed / 18 failed / 1 skipped. The 18 are the pre-existing route-ordering e2e failures (baseline 652 pass / 18 fail); 20 new tests, all pass.
- Frontend: build and lint clean. 214 passed / 2 failed. The 2 are the pre-existing stale marketplace-filter tests (baseline 208/2); 6 new tests pass.
- Not run here: real browser check against a live DB (Prisma engine unavailable in sandbox; service logic tested with in-memory fakes).

## Known issues
- Pre-existing failures above (scheduled: stale tests addressed in M7).
- Display-unit choice is stored per browser, not per account.
- Price sort under a display unit ranks in memory (ids only); fine for current volumes, revisit if listings reach tens of thousands.
- Listings in unconvertible units (e.g. Bales) are hidden when numeric price/qty filters are active under a display unit.

## Next milestone
M6A – crop / stage / metric catalogue and lab service configuration. Not started; awaiting approval.

## Decisions to preserve
- Conversions always go through the base unit; factors stay admin-editable; Maund default 40 kg.
- Seller's stored unit/price are never modified; conversion is display/search only.
- Seller APIs must never carry testing price fields.
