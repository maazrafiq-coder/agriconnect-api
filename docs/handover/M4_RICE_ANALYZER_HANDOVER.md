# M4 handover: e-Rice Analyzer

**Date:** 1 January 2027 · **Status:** built and tested locally, approved by the owner
**Branches:** `feat/m4-rice-analyzer` in both repositories, created from M3. Committed locally; not pushed or deployed.
**Design:** [M0_SYSTEM_AUDIT_AND_DESIGN.md](M0_SYSTEM_AUDIT_AND_DESIGN.md) · **Previous milestone:** [M3_EINSURANCE_HANDOVER.md](M3_EINSURANCE_HANDOVER.md)

The analyzer is **off** after deployment. It cannot be turned on until an Anthropic API key is set on the server.

**Not tested yet: the real Claude service and real rice photos.** Tests used a local stand-in for Claude and drawn grains.

**Update, 1 January 2027 (branch `feat/rice-report-format`, local only):** the report now follows the layout of `RiceAnalyzer_v21.html`. The first M4 version used AgriConnect's own layout, and this handover did not say so. See [section 16](#16-report-in-the-original-format).

## Owner's decisions

| Decision | How it was built |
|---|---|
| Fix the measurements | New measuring code. The user sets the scale on the photo. A failed measurement gives no size, breakage, score or grade |
| AgriConnect pays for Claude | Administrator switch and a daily limit for each user, 10 at first |
| Keep photos for 90 days | Adjustable by an administrator for new scans. Results stay |
| Ask for consent | Required for every scan, and checked by the server |

## 1. Requirements completed

| Requirement | Result |
|---|---|
| Inspect the existing HTML application first | Done. `RiceAnalyzer_v21.html` was not changed |
| No second login, no key in the website | Done |
| Choose white rice, brown rice or paddy; upload or take a photo | Done |
| Detailed results, saved history and PDF report | Done |
| Link to a listing; use when creating an auction | Done |
| Ask for official certification | Done, with a button to the existing laboratory page. The request form is not pre-filled |
| Never treated as a laboratory certificate | Done. Auctions still need a laboratory certificate |
| Photo retention | Done |
| Notification when finished | Done |

## 2. Features implemented

1. The user chooses the sample and photo.
2. They place two points on the ruler, enter the distance and mark the grain area. Red lines show each centimetre, so a wrong scale is visible.
3. The browser measures the grains. The user can continue without sizes if there is no ruler.
4. They review, agree to the photo being sent, and submit.
5. The server sends the photo to Claude, saves the result and notifies the user.
6. The user can compare up to three scans, download the report or grain sizes, show the scan on a listing or auction, and delete the photo.

**What changed from the original analyzer**

| Original | Now |
|---|---|
| Read the ruler automatically, sometimes ten times wrong | The user sets and confirms the scale |
| No grains found could still give 100 and "Premium Export" | No score or grade |
| Counted ruler marks as grains | The ruler is outside the marked area |
| Kept sizes guessed by Claude when measuring failed | Never kept |
| Split small broken grains equally between B2 and B3 | Counted separately |
| Touching grains measured as one | Left out and counted. Refused above 30% |
| Failed on a light background | Works when the grains stand out |

Unchanged: the instructions to Claude (word for word), the model and the scoring formula. Scoring is stricter only in giving no score when chalky or damaged grains were not judged.

## 3. Backend changes
- New module `src/rice`: scans, Claude connection, settings, report and a job every 10 minutes.
- The job deletes expired photos and closes scans interrupted by a restart. A photo is recorded as deleted only after the storage confirms it.
- The server checks the measurement and calculates every percentage, the score and the grade itself.
- Hidden photo details, such as location, are removed.
- New package: `@anthropic-ai/sdk`.

## 4. Frontend changes
- New page `/rice-analyzer`, in the Services menu, with New scan and My scans.
- Rice photo analysis panel on listings and seller auctions, for approved users.
- Optional scan choice when creating a rice auction.
- Admin → e-Rice Analyzer: switch, limits, use and photos not deleted on time.

## 5. Database changes
- Tables `rice_scans` and `rice_scan_links`; one new notification type.
- The database refuses a score without results, changes to a finished scan, and a link to more than one place.

## 6. Prisma migrations created
`20270105100000_m4_rice_scans`. It only adds; no existing row changes. Applied to local test databases only.

## 7. API endpoints added

| Access | Endpoints under `/rice-scans` |
|---|---|
| Public | `GET /info` (on or off, and limits only) |
| Approved users, own scans | `POST /`, `GET /my`, `/link-options`, `/:id`, `/:id/image`, `/:id/report`; `DELETE /:id/image`; `POST /:id/links`; `DELETE /links/:id` |
| Approved users, shared scans | `GET /for/listing/:id`, `/for/auction/:id`, and the report |
| Administrator | `GET /admin/overview`, `GET` and `PUT /admin/config` |

No existing endpoint changed.

## 8. Roles and permissions changed
- No new role. Any approved user may scan.
- Buyers see shared results, never the photo or the owner's reference.
- Administrators see totals and scan numbers. They cannot open photos or results.

## 9 and 10. Tests performed and results

| Check | Result |
|---|---|
| Backend unit tests | 1,342 passed, 1 skipped |
| Database tests | 113 passed: 10 rice, 14 insurance, 17 eLoan, 72 other |
| Full rice journey on the running backend | 96 of 96 checks passed |
| eLoan, eAuction and eInsurance journeys, repeated | 155 of 155, 247 of 247 and 237 of 237 |
| Frontend tests | 486 passed |
| Type check, lint | Passed. 0 errors, and only warnings that existed before |
| Builds | Both succeed |

**Checked by hand on screen:** a full scan from photo to result, sharing it on a listing, the buyer's view, the PDF and the administrator page. The results were also checked at phone size. A drawn photo with 90 grains of 7.2 × 1.8 mm, 10 of them broken, was measured exactly.
**Not checked by hand:** marking the ruler on a real phone, the phone camera, and choosing a scan in the auction form.

**Faults found and fixed during the screen check**
- Dragging a ruler point could be ignored just after moving another one.
- An area that cut through many grains could leave out the broken ones and score 100. It is now refused above 30%.

**First run:** some eLoan and insurance database tests timed out when five suites ran together and the computer ran out of memory. All passed when repeated with fewer at a time.

## 11. Outstanding issues
- **Real photos:** accuracy is unknown until 3 to 5 real scans with hand-measured lengths are compared.
- **Real Claude service:** never called. To keep the original's fixed temperature of 0, the server asks for an older API version (`2023-06-01`). Confirm this works in the first live scan.
- **Scoring:** the original formula gave 92 and "Premium Export" to a sample with 11% broken grains. Decide with a rice expert whether the formula is right.
- **PostgreSQL 16:** tests ran on version 18. Repeat the database tests on 16 before release.
- **OTP delivery (BE-3)** is still needed before launch.

## 12. Known limitations
- Measuring happens in the user's browser. The server refuses impossible values, but a determined user could send false ones, or photograph selected grains. This is one more reason it is not a certificate.
- The scale depends on the user, a flat ruler and a photo from straight above.
- Percentages are by number of grains, not weight.
- Chalky, damaged and foreign matter figures, and variety, are Claude's estimates.
- The daily limit is per user. There is no limit on total spending; set one in the Anthropic Console.
- Reports stay in storage after the photo is deleted.

## 13. Dependencies on external providers
- **Anthropic**, outside Pakistan, receives the photo, sample type and measurements. Names, phone numbers and references are not sent.
- Estimated cost US$0.07 to 0.10 per scan; not measured.
- Check Anthropic's data retention terms and Pakistani privacy requirements before launch.

## 14. Deployment requirements
1. Obtain approval for each of the five waiting migrations (two M1, one each M2, M3 and M4). Back up the database and confirm it can be restored.
2. Create an Anthropic account and key, and set a monthly spending limit there.
3. In Railway, add `ANTHROPIC_API_KEY`. Never put it in Vercel, GitHub or chat. `RICE_ANALYZER_MODEL` is optional.
4. Deploy the backend first. Deploying it may run the migrations automatically.
5. Check `/api/v1/health/ready` and the logs, then deploy the frontend.
6. Smoke-test the existing services, then turn the analyzer on and make one real scan.

A code rollback does not undo the migration.

## 15. Exact next steps
1. Done: the owner approved M4.
2. M4 is committed locally on `feat/m4-rice-analyzer`. Pushing and releasing need separate approval.
3. The owner supplies real rice scans; compare the results with hand measurements.
4. Start M5 (final integration) when the owner asks.

## 16. Report in the original format

**Restored from `RiceAnalyzer_v21.html`:** section order, validation list, main and other varieties, a tile for each grain, coloured bars, defects, size and colour breakdown, things a photo cannot show, PDF with separate tables, full Excel report with a grain sheet, and comparison as PDF and Excel.

**Kept different on purpose**

| Original | AgriConnect | Why |
|---|---|---|
| "Inspection Report" | "Photo Report", with "Indicative only. Not a laboratory certificate." | It must not look like a certificate |
| Shows guessed sizes without a ruler | Leaves them blank | Guessed sizes are never kept |
| Labels head broken as 75% or more | 65 to 84%, and B1 as 50 to 64% | These are the limits the original's measuring code uses |
| Price tier and market shown as facts | Labelled as Claude's opinion, and only beside a real score | Buyers could mistake them for a grade |
| FSSAI and Codex lines | Left out, and not saved | A photo cannot show that rice meets a food standard |
| Contact typed for each scan | Taken from the owner's account. Buyers never see it, the reference or the grain list | Privacy |
| Missing figures could be marked "best" | Only real figures are compared | Correctness |
| Print button | Print the PDF | One layout to maintain |

**Code:** `src/rice/rice-report.ts` (PDF, Excel, comparison), `checksOf` and `opinionOf` in `rice.util.ts`, and a small Excel writer, `src/common/xlsx`. No new package.
**API:** new `GET /rice-scans/compare?ids=&format=` (2 to 5 of the person's own scans); `GET /rice-scans/:id/report` accepts `format=pdf` or `xlsx`. A scan now also returns `checks`, and to its owner `contact` and the group of each grain.
**Database:** no migration. The extra details are stored in the existing `assessment` field. Scans saved earlier still open; details that were not stored are left out or shown as not assessed.
**Instructions to Claude:** unchanged.
**Release:** backend first, then frontend.

| Check | Result |
|---|---|
| Backend unit tests | 1,410 passed, 1 skipped |
| Database tests | 237 passed |
| Rice journey on the running backend | 115 of 115 checks passed |
| Frontend tests | 492 passed |
| Type check, lint, builds | Passed, no errors |

Both Excel files were opened in Microsoft Excel. The screens were checked at computer and phone size, with a stand-in for Claude.
**Still not tested:** the real Claude service and real rice photos.
