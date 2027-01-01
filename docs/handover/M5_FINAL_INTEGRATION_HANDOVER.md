# M5 handover: final integration and release plan

**Date:** 1 January 2027 · **Status:** built and tested locally, approved by the owner
**Branches:** `feat/m5-final-integration` in both repositories, created from M4. Committed locally; not pushed or deployed.
**Earlier milestones:** [design](M0_SYSTEM_AUDIT_AND_DESIGN.md) · [eLoan](M1_ELOAN_HANDOVER.md) · [eAuction](M2_EAUCTION_HANDOVER.md) · [eInsurance](M3_EINSURANCE_HANDOVER.md) · [e-Rice Analyzer](M4_RICE_ANALYZER_HANDOVER.md)

The four services work together in local tests. They are **not ready for real users** until the launch blockers in section 11 are closed. All four stay off after deployment.

## 1. Requirements completed

| Integration asked for | Result |
|---|---|
| eLoan and warehouse | Done. Pledged goods cannot be sold, listed, auctioned or released until the bank releases them |
| eLoan and eInsurance | Done. A bank can require insurance; the policy is linked to the loan |
| eAuction and laboratory | Done. A valid certificate for the exact lot is required; delivery can be inspected |
| eAuction and warehouse | Done. The goods are reserved and cannot be offered twice |
| eAuction and transport | Done, using the existing transport booking |
| eAuction and eInsurance | Done. Either side can insure the booked shipment before it leaves |
| Analyzer and marketplace | Done. Results are extra information, never a certificate |
| Admin view across the services | Done, new in M5 |

## 2. Features implemented in M5
- **Admin dashboard:** what is waiting in each service, with links, and a count of running loans, auctions, policies, claims and scans.
- **Storage warning:** the owner, the warehouse and any buyer are told once when storage of auctioned goods ends within 14 days.
- **Transport notifications** open the right shipment (FE-1).
- **Auction award:** explains who books transport and when the shipment can be insured.
- **Clearer messages** when goods are refused because they are pledged or reserved.

**Fault found and fixed:** a stock release approved by the old server after the migration (during the switchover, or after a rollback) was missing from the new stock record. Goods that had left could still have been pledged or sold. They are now counted as gone and listed for administrators.

## 3. Backend changes
`stock`, `warehouse` (gate-out approval), `auctions` (storage warning, messages), `loans` (message), `stats` (services summary), `notifications/destinations` and the services that notify transporters. The database error message no longer tells the public to run `prisma db push`, and `RUNBOOK.md` no longer recommends it. Compatible security updates are in `package-lock.json`.

## 4. Frontend changes
Admin overview, transport portal links, auction award window, one new API function, and a security update of `react-router-dom` to 6.30.6.

## 5 and 6. Database changes and migrations
M5 adds none. Five migrations from M1 to M4 are waiting; see the release plan.

## 7. API endpoints added
`GET /admin/services/summary`: counts only, no names or amounts.

## 8. Roles and permissions changed
None. The new route is for administrators only.

## 9 and 10. Tests performed and results

| Check | Result |
|---|---|
| Backend unit tests | 1,342 passed, 1 skipped |
| Backend database tests | 116 passed |
| Frontend tests | 490 passed |
| Journeys through the running API | eLoan 155, eAuction 247, eInsurance 237, e-Rice Analyzer 96: all passed |
| One lot financed, insured, auctioned, transported and delivered | 189 of 189 passed |
| Access check of 478 routes: no login, unapproved account, wrong role | No route wrongly open. 10 are public on purpose |
| Registering as administrator or moderator | Refused |
| Migration rehearsal with about 31,000 existing rows | Passed |
| Backup and restore rehearsal | Row counts, triggers, indexes and constraints match |
| Type checks, both builds | Passed |
| Lint | 0 errors; 19 backend and 10 frontend warnings |
| New screens | Admin overview and award window checked at computer and phone size; transporter link at computer size |

**Not tested:** PostgreSQL 16 (only 18 is installed here; GitHub's checks on a pull request use 16), real production data, the deployed Railway and Vercel sites, the real Claude service, real rice photos, and hundreds of bidders at once.

## Release plan

### The five migrations

| Migration | What it does |
|---|---|
| `20270102100000_m1_stock_institutions_eloan` | 18 new tables; new optional columns on listings, warehouses and receipts |
| `20270102110000_m1_stock_backfill` | Builds the stock record from existing receipts and releases |
| `20270103100000_m2_auctions` | 11 new tables; new optional columns on listings, releases and lab requests |
| `20270104100000_m3_insurance` | 10 new tables |
| `20270105100000_m4_rice_scans` | 2 new tables |

- **Existing data:** nothing is deleted, renamed or changed. In the rehearsal every existing row was identical afterwards.
- **Locks:** existing tables are locked briefly. The rehearsal took about 2 seconds while the old server kept working without errors; its slowest group of requests took 0.2 seconds. Production may differ. Release at a quiet time.
- **Old mistakes become visible:** a receipt with more released than received is listed for administrators and cannot be pledged or released until reviewed.

### Steps
Each numbered production step needs the owner's approval. Approval to deploy is not approval to migrate.

1. **Prepare.** Close the launch blockers that apply. Confirm which branch Vercel deploys. Open pull requests and wait for GitHub's checks, including PostgreSQL 16.
2. **Confirm** the commit, and that exactly these five migrations are pending in production (`prisma migrate status`).
3. **Back up** the production database, restore the copy into a separate new database, and compare row counts. Record the time.
4. **Ask the warehouses not to request or approve releases** during the release.
5. **Deploy the backend** by merging to `milestones-1-5`. Railway then runs the migrations automatically. Check the log for `[entrypoint] prisma migrate deploy` and five applied migrations.
6. **Check** `/api/v1/health/ready`, the logs, and the admin dashboard for stock problems.
7. **If a receipt says "A release is missing from the stock record"**, the balance is already right. To tidy the record, close that release's reservation if one is open, then run the release statement of the backfill again. It adds only what is missing. This is a production change and needs approval.
8. **Deploy the frontend.**
9. **Smoke-test** login, marketplace, offers, orders, transport, laboratory, warehouse and every portal.
10. **Turn services on one at a time** in admin settings, only when their blockers are closed.

### If something goes wrong
- **A migration fails:** the new server does not start. Keep the old one running, read the error, and do not retry blindly.
- **A fault in a new service:** turn that service off in admin settings first.
- **A fault in the new code:** prefer a corrected release. Going back to the old code is possible, because it can read and write the new database, but:
  - It does not undo the migrations.
  - It does not know about pledges or auction reservations, so **never go back once a real loan or auction has held goods**.
  - It cannot show the notifications of anyone who has received an auction, insurance or analyzer notification.
- **Damaged data:** restore the backup. Everything entered since the backup is lost, so this is the last resort.

## 11. Outstanding issues

**Launch blockers**

| Blocker | Affects |
|---|---|
| Login codes are not sent, and test mode accepts one fixed code for every account | All real users |
| Legal advice on pledging goods and online lending | eLoan |
| Legal advice on SECP licensing and the processing fee | eInsurance |
| Legal advice on Punjab registration for online agricultural markets | eAuction |
| At least one real, approved bank, and one licensed insurer | eLoan, auction deposits, eInsurance |
| Real scans with hand-measured lengths, an Anthropic key in Railway, and one live scan | e-Rice Analyzer |

**Other**
- **Vulnerable packages (BE-10):** 18 affected backend packages and 2 frontend packages remain. Most need a major upgrade of NestJS and React Router. File upload handling is among them.
- **Rice score:** the original formula gave "Premium Export" to a sample with 11% broken grains. A rice expert should confirm it.
- Older items are in `docs/KNOWN_ISSUES.md` of each repository.

## 12. Known limitations
- Payments are made outside AgriConnect and confirmed by the bank or insurer.
- Live auction updates have not been tried through Railway. If they fail, the page refreshes every 5 seconds.
- Rice is measured in the user's browser, so a dishonest user could send false figures.
- Notifications appear only inside AgriConnect.

## 13. Dependencies on external providers
Banks, insurers, approved laboratories, Anthropic, and an SMS or email provider (not chosen). Existing: Railway, Vercel and S3 storage.

## 14. Deployment requirements
- No new required settings. `ANTHROPIC_API_KEY` is needed only for the analyzer.
- Keep `TRUST_PROXY=1`. Never set `DB_SETUP_MODE=push`.
- Backend before frontend.

## 15. Exact next steps
1. Done: the owner approved M5 and it is committed locally.
2. The owner decides when to open pull requests. Pushing the feature branches does not deploy the backend; merging to `milestones-1-5` does. Check Vercel's settings first.
3. Close the blockers, then follow the release plan.
