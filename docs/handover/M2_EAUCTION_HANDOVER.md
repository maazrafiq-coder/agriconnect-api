# M2 handover: eAuction

**Date:** 31 December 2026 · **Status:** built and tested locally, approved by the owner
**Branches:** `feat/m2-eauction` in both repositories, created from M1. Committed locally; not pushed or deployed.
**Design:** [M0_SYSTEM_AUDIT_AND_DESIGN.md](M0_SYSTEM_AUDIT_AND_DESIGN.md) · **Previous milestone:** [M1_ELOAN_HANDOVER.md](M1_ELOAN_HANDOVER.md)

eAuction is **off** after deployment. An administrator turns it on in Admin → eAuction → Settings.
Deposits are off separately, until a partner bank is chosen.

## 1. Requirements completed

| Requirement | Result |
|---|---|
| Seller auctions and buyer procurement auctions | Done |
| All listing fields in the brief | Done |
| Laboratory certificate tied to one warehouse receipt | Done. Checked at submission, approval, start, closing and procurement award |
| Expired, suspended or revoked certificates block an auction | Done. A live auction is cancelled if its certificate is withdrawn |
| Live screen: price, next bid, countdown, participants, history | Done |
| Every bid checked by the server; safe with simultaneous bids | Done, tested with parallel requests |
| Reserve, increment, limits, part quantities, extensions, cancellation | Done, configurable |
| Permanent bid history | Done, enforced by the database |
| Deposits | Done as a manual record. Only the partner bank's staff confirm money |
| Result, contract PDF, order, notifications | Done. The winner's order uses the existing order system |
| Full, partial, unsuccessful and cancelled results | Done |
| Inspection after delivery, comparison, dispute, second test, decision | Done |
| Buyer, seller and administrator dashboards | Done |
| Warehouse, laboratory and transport links | Done. Transport is requested from the order, as today |
| Insurance link | Belongs to M3 |

## 2. Features implemented

**Seller auction**
1. The seller asks a laboratory to test goods on a warehouse receipt. After its report, the laboratory issues a certificate.
2. The seller creates the auction and sends it for approval. The goods are reserved immediately.
3. An administrator approves it or sends it back.
4. Bidders accept the published rules and bid. Others see only a bidder number.
5. A bid near the end extends the auction, if the seller chose that.
6. At closing the server picks the winner, creates the award, the contract and the order.
7. The warehouse asks for the gate-out, and the seller approves it. Only then can the order be marked as in transit.

**Procurement auction**
1. A buyer describes what they need, including quality limits.
2. Sellers offer certified warehouse goods. The offered quantity is reserved.
3. After closing, the buyer compares the offers and accepts one or several, with a reason. Offers lapse if the buyer does nothing.

**Quality check after delivery**
1. Within the stated days, the buyer orders an inspection from a different laboratory.
2. The server compares the results with the certificate and the limits set before the auction.
3. If a result is beyond the limits, the order is frozen. The seller can answer, and either side can order a second test from a third laboratory.
4. AgriConnect accepts the goods, confirms a price reduction both sides agreed, or cancels the award.

An award can be cancelled for quality only when the latest laboratory result is beyond the limits. A complaint alone is never enough.

## 3. Backend changes
- New module `src/auctions`: rules, configuration, certificates, auctions, live updates, bidding, closing, deposits, quality cases and scheduled jobs.
- `StockService` has a new `AUCTION` hold. The existing receipt lock prevents the same goods being pledged, listed or auctioned twice.
- Orders: auction orders cannot be cancelled by the parties, shipped while the warehouse holds the goods, or completed during an open quality case. Order responses now include the award and any agreed reduction.
- Warehouse: a gate-out request can name an award, and the pass names the buyer.
- Quality catalogue: administrators choose which measurements a certificate must include.
- A cancelled order from a dispute also cancels its award.

**Change from the M0 design:** live updates use Server-Sent Events instead of Socket.IO. They need no new package, work across several servers, and carry no bids. If the connection fails, the page asks every 5 seconds.

## 4. Frontend changes
- New pages `/auctions` and `/auctions/:id`, linked from Services.
- New "Auctions" tab for buyers and sellers, "Lot certificates" for laboratories, "Deposits" for banks, and "eAuction" for administrators.
- Warehouse → Gate-Out Passes lists goods sold by auction. No prices are shown.
- Orders from an auction hide "Cancel order", link to the award and show an agreed reduction.

## 5. Database changes

| Existing table | Change |
|---|---|
| `products`, `gate_out_passes`, `testing_requests` | One optional column each |
| `crop_metrics` | `auctionRequired`, default false. Set to true for suggested measurements such as moisture and foreign matter, on every crop that has them |
| Enums | `AUCTION_UPDATE` notification, `AUCTION` stock hold |

New tables: `lot_certificates`, `auctions`, `auction_participants`, `auction_bids`, `auction_events`, `auction_awards`, `auction_deposits`, `quality_cases`, `quality_case_evidence`, `quality_case_events`, `auction_suspensions`.

Triggers keep bids, certificates, awards and events permanent, freeze approved terms, and stop awards exceeding the auctioned quantity. They exist only in the migration, not in `schema.prisma`.

## 6. Prisma migrations created
`20270103100000_m2_auctions`. It deletes nothing. It changes data only by setting `auctionRequired` on existing crop measurements. Adding columns and links takes short locks on the existing tables above.

**Three migrations are now waiting for one controlled release:** two from M1 and this one.

## 7. API endpoints

| Group | Routes under `/api/v1` |
|---|---|
| Public | `GET /auctions`, `/auctions/:id`, `/:id/bids`, `/:id/live`, `/:id/stream` |
| Creators | `POST /auctions`, `PUT /auctions/:id`, `/:id/submit`, `/:id/cancel`, `/:id/offers`, `/:id/award`, `/:id/decline-offers`, `GET /auctions/form-options`, `/auctions/dashboard` |
| Participants | `POST /auctions/:id/join`, `/:id/bids`, `GET` and `POST /:id/deposit` |
| Awards | `/auctions/awards/:id`, plus `/contract`, `/problem`, `/labs`, `/inspection` |
| Quality cases | `/auctions/cases/:id`, plus `/lab`, `/withdraw`, `/respond`, `/verification`, `/adjustment`, `/evidence` |
| Bank | `/auctions/deposits/bank`, `/auctions/deposits/:id/verify`, `/outcome`, `/proof` |
| Certificates | `/lot-certificates`, plus `/mine`, `/labs/:cropId`, `/tests`, `/lab`, `/:id/status`, `/:id/document` |
| Administrator | `/auctions/admin`, with settings, review, cancel, bids, awards, cases and suspensions |
| Modified | `GET /orders`, `GET /orders/:id` (added `auctionAward`), gate-out request (added `auctionAwardId`), new `GET /warehouse/gate-out/auction-awards` |

## 8. Roles and permissions changed
No new role. The full table is in [PERMISSIONS_MATRIX.md](../PERMISSIONS_MATRIX.md).

| Role | Access |
|---|---|
| Farmer, trader, miller, exporter | Sell by auction, bid, request offers, make offers |
| Buyer, investor | Bid and request offers |
| Testing agency | Issue, suspend and revoke its own certificates |
| Bank managers and approvers | Confirm deposits, refunds and forfeitures |
| Administrator | Approve, cancel, remove a bid, bar a person, decide disputes. Cannot bid or change terms |
| Moderator | No auction management |

The five public routes never return names or the reserve price.

## 9 and 10. Tests performed and results

| Check | Result |
|---|---|
| Backend unit tests | 1,240 passed, 1 skipped |
| Database tests | 89 passed: 20 auction, 17 eLoan, 52 other |
| Full auction journey over HTTP on the running backend | 247 of 247 checks passed |
| eLoan journey, repeated | 155 of 155 checks passed |
| Frontend tests | 435 passed |
| Type check, lint | Passed. 0 errors, and only warnings that existed before |
| Builds | Both succeed |

**Covered by the tests:** simultaneous bids, late bids, wrong users, unapproved users, guests, wrong laboratories, reused and withdrawn certificates, cancellation, deposits not received, quality disputes, second tests, price reductions and cancelled awards. A new bid reached a watching page in under 0.1 seconds on this computer.

**Checked by hand on screen:** bidding and being outbid live, creating and approving an auction, the buyer, seller, administrator, laboratory and warehouse screens, and two phone-size screens.
**Not checked by hand:** the procurement, deposit and laboratory forms, and submitting the quality case actions. Automated tests cover these.

**Faults found and fixed during testing**
- The auction form defaulted to kg beside a quantity in tons. The unit must now be chosen, and the review shows the total.
- Auction orders offered a "Cancel order" button that always failed.
- An agreed price reduction was missing from the order.
- A test setup would have failed on an empty database.

## 11. Outstanding issues
- **Legal:** Punjab law appears to require registration for online produce markets. Get legal advice before a real auction, including on the published rules and contract text.
- **OTP delivery (BE-3)** is still missing and is needed before launch.
- **PostgreSQL 16:** tests ran on version 18. Repeat the database tests on 16 before release.
- **Live updates through Railway** are untested. If they are blocked there, pages fall back to asking every 5 seconds.
- **Load:** not tested with hundreds of bidders.

## 12. Known limitations
- Only goods in an AgriConnect warehouse can be auctioned or offered.
- The buyer cannot take over the goods inside the warehouse; they must leave through a gate-out.
- Goods returned after a cancelled award need a new warehouse receipt.
- AgriConnect cannot detect every case of linked accounts bidding together. Administrators can bar people and remove bids.
- An agreed reduction does not change an invoice already issued. The order shows the amount now due, and the parties settle the difference directly.
- The platform fee stays on the original amount after a reduction.
- Required measurements are my suggestions for each crop. Review them before launch. A crop without any cannot be auctioned.
- Each server supports up to 2,000 live viewers. Others use the 5-second refresh.

## 13. Dependencies on external providers
- At least three approved laboratories per crop: one certifies, one inspects and one does a second test.
- A partner bank, only if you want deposits.
- No new third-party service or package.

## 14. Deployment requirements
1. Obtain approval for each of the three waiting migrations, then back up the database and confirm it can be restored.
2. Deploy the backend first. Deploying it may run the migrations automatically.
3. Check `/api/v1/health/ready` and the logs, then deploy the frontend.
4. Leave eAuction off. Check the required measurements of each crop and the published rules in Admin → eAuction → Settings.
5. Smoke-test login, marketplace, offers, orders, testing and warehouse gate-out.
6. Turn eAuction on only after legal advice.

No new environment variable is needed. A code rollback does not undo the migrations. The new enum values and columns are harmless to the older code.

## 15. Exact next steps
1. Done: the owner approved M2.
2. M2 is committed locally on `feat/m2-eauction`. Pushing and releasing need separate approval.
3. Before M3 (eInsurance), decide D11: whether warehouses may keep selling their own insurance. Take SECP advice on the insurance marketplace.
4. Before M4, send the correct Rice Analyzer file (D12).
