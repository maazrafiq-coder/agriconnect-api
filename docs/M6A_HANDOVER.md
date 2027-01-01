# AgriConnect – Milestone 6A Handover: Crop / stage / metric catalogue and lab service configuration

## Architecture
Unchanged (NestJS 10 / Prisma 5 / PostgreSQL; React 18 / Vite 5). New backend module `src/quality`. Builds on M1–M2B.

## Completed milestone
M6A – the data foundation for crop-wise quality testing: master list of crops, product stages and quality metrics; laboratories configure the tests they offer; administrator approves new metrics. The testing-request workflow itself (M3/M4) is NOT changed yet.

## Features
- 23 crops seeded (the full list in the brief) with stages and a suggested metric set each (e.g. Rice: grain length, moisture, broken, foreign matter, damaged, chalky, milling recovery, colour, aroma). New crops/stages/metrics can be added by the admin with no code change.
- Laboratory "Test services" tab: choose crop and stage (or all stages), see approved metrics, set method/standard and indicative price, offer / pause / resume / remove a test. Quantitative vs qualitative, unit shown.
- Labs can propose new metrics (name, type, unit, allowed values, description). They go to PENDING_REVIEW and are usable only by the proposing lab, and only as unavailable, until approved.
- Admin: Settings → Quality Testing. Review queue with Approve (editing the standardised name/unit), Reject, Request changes (note required); labs see the note and can amend and resubmit. Master list, activate/deactivate, crop↔metric assignment, stage management, "Load default catalogue".
- Duplicates are blocked by name/slug; a metric already used by lab services cannot have its unit or type changed (create a new one instead).
- Price confidentiality: `indicativePrice` is returned only by `/quality/lab/*` (owning lab) and never by the public catalogue. Admin metric list carries no prices.
- Audit trail for crop/stage/metric/service actions and every review decision.
- History protected: no code touches `TestingRequest`; catalogue edits cannot change old requests or reports.

## Files
Backend: `prisma/schema.prisma`, `prisma/migrations/20261207100000_m6a_quality_catalogue/migration.sql`, `prisma/seed.ts`, `src/quality/*` (module, controller, services, DTOs, util, seed data, spec), `src/app.module.ts`, public-routes spec, `docs/PERMISSIONS_MATRIX.md`.
Frontend: `components/admin/QualityPanel.jsx` (+test), `components/admin/SettingsPanel.jsx`, `components/testing/LabServicesPanel.jsx` (+test), `pages/TestingAgencyDashboard.jsx`, `lib/api.js`.

## Database changes
New tables `crops`, `crop_stages`, `quality_metrics`, `crop_metrics`, `lab_test_services`; enums `MetricValueType`, `MetricStatus`. Additive, re-runnable. Partial unique indexes (one service per lab×crop×metric×stage, with NULL stage as its own slot) and a non-negative price CHECK are in the SQL file only, so run it once manually if you use `db push`. Verified on PostgreSQL 16: runs twice cleanly; duplicate services and negative price rejected.

## API changes (all new)
Public: `GET /quality/crops`, `GET /quality/crops/:slug/metrics`.
Lab: `GET /quality/lab/services`, `GET /quality/lab/catalogue/:slug`, `PUT /quality/lab/services`, `PATCH|DELETE /quality/lab/services/:id`, `GET|POST /quality/lab/metrics`, `PATCH /quality/lab/metrics/:id`.
Admin: `/quality/admin/crops` (+stages, metrics assignment), `/quality/admin/metrics` (+ `/:id/approve|reject|request-changes`), `POST /quality/admin/seed-defaults`.

## Env vars
None.

## Tests
- Backend: tsc and nest build clean. 690 passed / 18 failed / 1 skipped. The 18 are the pre-existing route-ordering e2e failures (baseline 672 pass / 18 fail). 18 new tests pass.
- Frontend: build and lint clean. 219 passed / 2 failed: the same pre-existing stale marketplace-filter tests (baseline 214/2). 5 new tests pass.
- Not run: real Prisma client against a live DB (engine unavailable in sandbox; service logic tested with in-memory fakes, SQL verified separately).

## Known issues
- Pre-existing failures above (stale tests fixed in M7).
- Buyers don't see lab-specific metrics yet; that arrives with the request flow (M3/M4).
- Seeded crops are not yet linked to the marketplace stage filter (M7).
- `lab_test_services.agencyId` references `testing_agency_profiles.userId`, same convention as `TestingRequest`.

## Next milestone
M3 – buyer testing request → seller confirmation → lab, using this catalogue. Not started; awaiting approval.

## Decisions to preserve
- Lab prices never appear on seller-facing or public APIs.
- Approved metrics are shared master data; unit changes on in-use metrics are blocked.
- Seeding never overwrites admin edits.
- Crop slug stays stable when renamed.
