# M0: System audit and solution design

eLoan, eAuction, eInsurance and e-Rice Analyzer. Prepared 31 December 2026.

**Status: awaiting owner approval. No application code, schema or branch was changed.**

| Repository | Branch | Commit audited |
|---|---|---|
| `agriconnect-api` | `milestones-1-5` | `c0ae792` |
| `agriconnect` | `round3-frontend` | `95c2d21` |

How to read this document:
- **[Code]** means confirmed in the source code.
- **[Verified]** means read on the cited page.
- **[Reported]** means seen only in a search result or automated page summary. Check it before relying on it.
- **[Recommendation]** means our own proposal.

Contents: 1 Decisions needed · 2 Branch status · 3 Audit · 4 Shared foundations · 5 eLoan · 6 eAuction · 7 eInsurance · 8 Rice Analyzer · 9 Cross-service rules · 10 Delivery plan · 11 Test baseline · 12 Sources

---

## 1. Decisions needed from the owner

### Needed before M1

| # | Question | Recommendation |
|---|---|---|
| D1 | What happens to the current loan flow, where staff approve on the bank's behalf? | Stop **new** applications through it once eLoan is live. Keep existing liens working until cleared. |
| D2 | Can part of a receipt be pledged? | Pledge the whole receipt at first. Allow partial **release** when the bank authorises it. |
| D3 | Who may borrow? | Farmers and traders, as you described. Leave millers and exporters off until a bank asks. |
| D4 | One login per bank, or several staff? | Several staff, with one person preparing and another approving disbursement and settlement. |
| D5 | Which branch should this work use? | A new branch in each repository. Pushing `milestones-1-5` can deploy to production and run migrations. |
| D6 | How do we test against a real database? | Install Docker Desktop or PostgreSQL 16 on this computer. The local `.env` points to production. **Correction, 31 December 2026:** PostgreSQL 18 was already installed. M1 was tested on a separate, disposable PostgreSQL 18 database. |

### Needed before M2, M3 or M4

| # | Milestone | Question | Recommendation |
|---|---|---|---|
| D7 | M2 | Must auctioned goods be in an AgriConnect warehouse? | Yes for seller auctions at first. It is the only reliable way to prevent double selling. |
| D8 | M2 | How does the certificate rule apply to buyer procurement auctions, where the buyer has no stock? | Each **seller** must attach a certified lot before making an offer. |
| D9 | M2 | Who receives earnest money? AgriConnect must not hold money. | A named partner-bank account. Keep deposits switched off until one exists. |
| D10 | M2 | Has a lawyer confirmed whether AgriConnect must register as a "virtual market" in Punjab? | Get this answer before any public auction (section 6.8). |
| D11 | M3 | What happens to the current storage insurance, sold in the warehouse's own name? | Stop new sales when eInsurance launches, and take SECP advice now (section 7.2). |
| D12 | M4 | Which analyzer file is the correct one? | Please send it. Several versions exist on this computer (section 8.1). |

---

## 2. Branch status

| Repository | Compared with GitHub | Action |
|---|---|---|
| Backend | Local is 5 merge commits behind and 0 ahead. **File contents are identical.** | A fast-forward is safe. Awaiting approval. |
| Frontend | Up to date | None |

The missing records are the merges of backend pull requests 2 to 6. Both repositories also have untracked `CLAUDE.md` and `docs/KNOWN_ISSUES.md` files, which were left untouched.

---

## 3. Audit of the existing system

### 3.1 What can be reused [Code]

| Need | Existing part |
|---|---|
| Bank and insurer roles | `BANK` and `INSURANCE` already exist in `UserRole`. Neither has a portal or public sign-up. |
| Approval gate | `@RequireApproved()`, `RolesGuard`, and the permissions matrix test |
| Document requests | `ReviewClarification` threads with attachments |
| Deposited stock | `StorageBooking`, `WarehouseReceipt`, `GoodsReceiptNote`, `GateOutPass` |
| Loan holds | `BankLien`, which already blocks gate-out while pending or active |
| Commodity value | Admin-maintained `CommodityPrice` |
| Laboratory certificates | `TestingRequest` and versioned `TestingReport`, protected from edits by a database trigger |
| Concurrency | Row locks, guarded updates, partial unique indexes, `Idempotency-Key` |
| Orders and invoices | `Order`, `SellerInvoice`, payment terms, payment evidence |
| Files and PDFs | Private S3 storage with signed links; `renderPdfDocument` |
| Notifications | `NotificationsService`, `destination()`, frontend deep links |
| Interface | `PortalLayout`, `DataTable`, `RequestFlowModal`, `ActionRequired`, `ConfirmDialog` |

`RequestFlowModal` already provides the details, review, submit and reference-number steps you asked for.

### 3.2 What already exists for loans

The current flow is: depositor applies, goods are held, staff confirm, the lien becomes active, and the warehouse or staff record clearance.

It is a useful base, but it does not meet the M1 requirements:

| Requirement | Today [Code] |
|---|---|
| Bank decides | An administrator or moderator decides for the bank |
| Bank-defined products | None. The bank list is fixed in `BankLienModal.jsx`. |
| Configurable terms | The 70% limit is fixed in code. The browser submits 8% and 6 months for every application. |
| Disbursement recorded separately | Approval immediately records a disbursement |
| Repayment schedule | None. Clearance records one repayment equal to the original loan. |
| Bank releases the pledge | The **warehouse** can record the bank's clearance |
| Complete history | A new application on the same receipt **overwrites** the previous one |

### 3.3 Problems that affect the new services

These were found by reading the code. They have not been reproduced on a database.

| # | Severity | Problem | Effect |
|---|---|---|---|
| A1 | High | Applying for a loan does not check for approved gate-out passes. | Goods already released could be used as collateral. |
| A2 | High | Gate-out quantity is not checked against stored stock, and earlier passes are not deducted. | More stock can be released than was deposited. |
| A3 | High | The lien check and gate-pass approval are separate steps, not one locked transaction. | A loan and a release could both succeed at the same moment. |
| A4 | High | Marketplace listings have no link to warehouse receipts. | Pledged stock can still be listed and sold. |
| A5 | High | The warehouse can clear a lien by typing any reference, and no audit record is written. | Collateral could be released without the bank. |
| A6 | Medium | `actualQuantityTons` is not validated on the server when a receipt is issued. | Zero, negative or unrealistic quantities are possible. |
| A7 | Medium | Receipt value is fixed when issued, and expiry is never enforced. | Loans could rely on outdated values or expired receipts. |
| A8 | Medium | Unverified warehouses can issue receipts that support loans. | Weak collateral. |
| A9 | Medium | Audit writes are best effort and failures are hidden. | Not sufficient for financial records. |
| A10 | Medium | Buying storage insurance marks a policy active with no payment, and names the warehouse as provider. | See section 7.2. |
| A11 | High | The public warehouse page (`HowItWorksTab.jsx`) lists five "Bank Partners" with fixed loan percentages, rates and processing times. No source or agreement was found in either repository. | Users could rely on terms the banks never offered. |

A1 to A6 should be fixed in M1, because safe lending depends on them. A7 and A8 become loan eligibility checks. A11 should be removed at the latest when real bank products replace it in M1, and sooner if no such agreements exist.

### 3.4 Platform gaps

- **No scheduled jobs.** Reminders, expiry and auction closing need one.
- **No real-time connection.** Live auctions need one.
- **A limit of 60 requests per minute per IP address.** Buyers sharing one office connection could be blocked during an auction.
- **In-app notifications only.** No SMS or email delivery exists.
- **OTP delivery is not implemented**, so testing uses a fixed code. This must be resolved before any real loan or auction.

### 3.5 Known-issues file is out of date

`docs/KNOWN_ISSUES.md` lists BE-1 (public staff registration), BE-2 (missing seller role) and BE-4 (lint errors) as open. The current code, tests and lint run show all three as addressed. The test counts in `CLAUDE.md` are also old. Both files are uncommitted, so they were not edited.

---

## 4. Shared foundations [Recommendation]

Built in M1 and reused by later milestones.

### 4.1 One stock ledger

Every service must ask the same question: *how much of this receipt is free?*

- **`stock_movements`**: permanent record of quantity received and released.
- **`stock_holds`**: quantity reserved for a loan, auction, award, listing or pending gate-out.

```
Available = received - released - active holds
```

Every change locks the receipt row first, recalculates, then writes. Database constraints back this up. Quantities use `Decimal`, not `Float`.

Existing receipts need a one-time backfill. Receipts with inconsistent gate-out records should be **reported for review, not corrected automatically**.

### 4.2 Institutions

- **`institutions`**: bank or insurer, licence number, licence expiry, status and conventional or Islamic capability.
- **`institution_members`**: staff accounts, each a preparer, approver or manager.
- **`institution_documents`**: private files with review status and expiry.

Approval has two parts: the person's normal KYC and the institution's own approval. Suspending an institution stops new business, but existing loans, policies and claims stay accessible so they can be completed.

### 4.3 Financial records

- **`financial_entries`**: append-only, with a unique reference, amount, date, person and supporting record. Corrections are reversing entries.
- A database trigger refuses edits and deletions.
- Critical audit records are written **inside** the same transaction, so an action cannot succeed without its audit record.
- The existing `transactions` table stays as it is for current modules.

### 4.4 Scheduled jobs

Use `@nestjs/schedule` with a PostgreSQL lock, so a job runs once even with several servers. Jobs must be safe to repeat. Rules never depend on a job being on time: a late bid is refused even if the closing job has not run.

### 4.5 Access to documents

- Banks see KYC only for their own applicants, after the applicant consents, and each viewing is logged.
- Files use short-lived signed links after an ownership check.
- Other people's records return "not found", so IDs cannot be guessed.

---

## 5. eLoan (M1)

### 5.1 Market practice

| Source | Finding | Status |
|---|---|---|
| HBL | Finances up to 70% of stored value against a pledged electronic warehouse receipt (EWR). Farmers aged 18 to 60. Needs CNIC, EWR and proof of cultivation. | [Verified] |
| BankIslami | Up to 70%, up to 270 days, Tijarah-based. Full settlement at or before maturity. Takaful is mandatory. Accepts farmers, farmer-traders and agri-firms. | [Verified] |
| Mobilink Bank | Up to 70%, Rs 50,000 to 5,000,000, for 6 to 9 months. Requires SECP-accredited warehouses. | [Verified] |
| Bank of Punjab | The supplied page returned no readable text. | Not verified |
| HBL key facts PDF | Could not be read with the tools available. | Not verified |
| Profit, June 2026 | 37 accredited warehouses, all in Punjab, with 461,550 tonnes of capacity. | [Verified] |

These figures are examples only. None will be placed in the code.

### 5.2 The main business risk

**An AgriConnect receipt is not the same as an EWR.** The bank pages above lend against EWRs, or against stock in accredited warehouses. EWRs are issued through a Collateral Management Company registered with SECP [Reported]. HBL specifically asks for an EWR issued through that system [Verified].

A bank may therefore refuse to lend against an AgriConnect receipt alone.

**[Recommendation]** Record each warehouse's accreditation and each receipt's external EWR number, and let every bank decide whether to require them. Speak to one partner bank before M1 is finalised. This is the biggest risk to eLoan being used.

### 5.3 Roles

| Role | Can do |
|---|---|
| Farmer, trader | Apply, supply documents, accept the agreement, report payments, view own loans |
| Bank preparer | Review, request information, prepare decisions, record payments |
| Bank approver | Approve, reject, confirm disbursement and settlement |
| Warehouse | Confirm the stock hold and carry out authorised releases |
| Administrator | Approve or suspend banks, monitor, handle operational disputes |

Administrators **cannot** approve loans or change bank terms.

### 5.4 Process

```
DRAFT → SUBMITTED → UNDER_REVIEW ⇄ INFO_REQUESTED
UNDER_REVIEW → APPROVED | REJECTED
APPROVED → AGREEMENT_ACCEPTED → DISBURSED → ACTIVE
ACTIVE → SETTLED, or ACTIVE → DEFAULTED → SETTLED | RECOVERED
Before disbursement: WITHDRAWN, EXPIRED or CANCELLED
```

"Overdue" is calculated from the schedule, not stored as a status.

1. **Submit.** The stock is held immediately, so it cannot be pledged twice or removed.
2. **Approve.** The approved amount may be lower than requested. The bank's final terms are frozen.
3. **Agree.** The borrower accepts the bank's uploaded agreement. The accepted version is recorded. Whether this is legally sufficient is for the bank to confirm.
4. **Pledge.** The warehouse acknowledges that it holds the goods for the bank.
5. **Disburse.** One bank user enters the date, amount and reference, and another confirms. The borrower can confirm receipt or raise a dispute. Only then does the loan become active.
6. **Settle and release.** The bank confirms the final amount and releases the pledge. The warehouse verifies and acknowledges it. Only then is stock available, and the settlement statement is produced.

### 5.5 Eligible amount

```
Available quantity × assessed price × bank percentage
then limited by the product maximum and other bank rules
```

- Uses verified stock only, less any existing holds.
- Shows the price source and date. A bank can set how old a price may be and replace the value with its own assessment.
- Labelled **indicative**. The server calculates it, and the bank decides the final amount.

### 5.6 Repayments

- Schedules support bullet, periodic and custom bank-entered repayments.
- The system drafts the schedule from the approved terms, and the bank confirms it. **The bank's figures are final.**
- A borrower's receipt upload creates a *reported* payment. The balance changes only when the bank verifies it.
- The bank records how each payment is split between principal, markup or profit, and charges.
- Conventional and Islamic products use their own wording and rules. Late charges are defined by the bank. Islamic treatment needs the bank's Shariah approval.
- Partial release needs bank authorisation, and remaining collateral must still cover the outstanding amount at the bank's percentage.

### 5.7 Data

New tables: `loan_products` (versioned), `loan_applications`, `loan_documents`, `loan_decisions`, `loans`, `loan_schedule_items`, `loan_payments`, `loan_pledges`, `loan_pledge_events`, `loan_status_events`.

Key protections:
- One active loan pledge per receipt (partial unique index).
- Approved terms cannot change (trigger).
- Pledge events and financial entries cannot be edited or deleted (trigger).
- The application keeps a copy of the product version it was made under.

`bank_liens` stays unchanged. One shared check covers both old liens and new pledges.

### 5.8 API and screens

New modules `src/institutions`, `src/stock` and `src/loans`:

| Area | Routes under `/api/v1` |
|---|---|
| Browse | `GET /loans/products`, `POST /loans/eligibility` |
| Borrower | `/loans/applications`, `/loans/my`, `/loans/:id/payments` |
| Bank | `/bank/products`, `/bank/applications`, `/bank/loans`, `/bank/members` |
| Warehouse | `/warehouse/pledges`, including acknowledge and release |
| Staff | `/institutions/admin`, `/loans/admin` (view only for commercial terms) |

| Screen | Contents |
|---|---|
| `/loans` | Banks, product comparison, eligibility estimate |
| Seller portal, `loans` tab | Dashboard, applications, schedule, payments, statement |
| `/bank-portal` | Overview, applications, loans, products, repayments, staff, documents |
| Warehouse portal, `pledges` tab | Holds and release instructions |
| Admin | Institutions and loan monitoring. The current queue remains for old liens. |

### 5.9 Outside systems

None required for M1. All bank actions are clearly labelled manual, bank-verified steps. Later options are EWR status from a Collateral Management Company, bank payment confirmation, and secured transactions registry filing. The registry covers movable assets including agricultural produce [Reported]. Filing would be the bank's responsibility.

### 5.10 Risks and controls

| Risk | Control |
|---|---|
| Same stock pledged or sold twice | Stock ledger, row lock, unique index |
| Collusion between warehouse and borrower | Verified warehouses, inspection records, bank visits |
| False bank | Licence review and approval by an administrator |
| False payment receipt | Bank verification required |
| Bank staff fraud | Separate preparer and approver, permanent audit |
| Price falls | Bank percentage, price-age limit, collateral alerts |
| Goods deteriorate or storage expires | Test date, expiry reminders, bank notification |

### 5.11 Main tests

- Two simultaneous applications for one receipt: exactly one succeeds.
- Loan application and gate-out at the same moment: exactly one succeeds.
- Approval alone never creates a disbursement.
- An uploaded receipt never reduces the balance.
- Rounding, final instalment, early settlement, partial payment and reversal.
- Partial release refused when remaining collateral is too low.
- Another bank, borrower or warehouse cannot see or act on the loan.
- Old liens still block gate-out and can still be cleared.

---

## 6. eAuction (M2)

### 6.1 Market practice

| Source | Finding | Status |
|---|---|---|
| AgriBazaar FAQ | Deposit required 2 hours before the start. Losing deposits returned 10 to 15 minutes after the end. Names hidden until the trade is confirmed. | [Verified] |
| AgriBazaar FAQ | Quality disputes: two samples go to an independent assayer, whose result decides settlement. | [Verified] |
| AgriBazaar terms | Both sell and buy auctions; a reserve price; bids can be improved but not withdrawn; deposits forfeited on default. | [Reported] |
| AgriBazaar terms | Contract notes say no automatic extension. | [Reported] |
| NAFED | Extends when a bid arrives in the last 3 minutes. | [Reported] |
| ITC MAARS | The supplied address does not exist. | Not verified |

Practice differs on extensions, so making them configurable is the right choice.

### 6.2 Roles

Approved farmers, traders, millers and exporters sell. Any approved user except staff and service providers may buy. Administrators approve, cancel and resolve disputes, but **cannot bid or change bids**.

### 6.3 Process

```
DRAFT → SUBMITTED → APPROVED → SCHEDULED → LIVE → CLOSED
CLOSED → AWARDED | PARTIALLY_AWARDED | UNSUCCESSFUL
CANCELLED is possible before award, with a reason
```

| | Seller auction | Procurement auction |
|---|---|---|
| Creator | Seller with certified stock | Buyer with a requirement |
| Winner | Highest valid price that meets the reserve | Chosen by the buyer from qualifying offers, with reasons recorded |
| Stock hold | When submitted for approval | When the seller makes an offer |

The reserve price is hidden, but bidders see whether it has been met.

### 6.4 Laboratory certificate

Existing reports lack a stock lot, certified quantity, validity date and revocation status. A new `lot_certificates` table adds these, pointing to one report version.

An auction cannot be approved or go live unless the certificate:
- was issued by a verified, active laboratory;
- belongs to the same warehouse receipt;
- covers the auctioned quantity;
- includes every required measurement for that crop;
- is not expired, revoked, disputed or replaced by a corrected report.

This is checked at submission, approval **and** start. For auctions, the laboratory should collect the sample itself, because a seller-supplied sample proves little about the lot.

### 6.5 Bidding

- Bids are sent as normal authenticated requests with an `Idempotency-Key`. A WebSocket only **broadcasts** updates, so existing security applies to every bid.
- Each bid locks the auction row and is checked against the database clock, read after the lock is obtained.
- Bids receive a sequence number and can never be edited or deleted.
- An equal price goes to the earlier bid.
- For divisible lots, quantity is filled by best price, then earliest bid. Bidders state whether they accept part of their quantity.
- The browser countdown is only a display. If the connection drops, the screen reloads the latest state and falls back to polling.

Socket.IO through NestJS is recommended. It adds one frontend and two or three backend packages. Running several servers also needs a shared message channel, which PostgreSQL can provide.

**Configurable rules:** opening price, reserve, increment, optional maximum, minimum quantity, extension window, duration and maximum count (or none), quality tolerances, deposit, payment deadline and cancellation policy. Rules are frozen when the auction is scheduled.

**No withdrawal** of a leading bid. An administrator may void an obvious error before closing, with a reason visible to participants.

### 6.6 Deposits

Statuses: `REQUIRED → REPORTED → VERIFIED → REFUND_DUE → REFUNDED`, or `ADJUSTED` or `FORFEITED`.

- AgriConnect records deposits but never receives them.
- A deposit counts only after the account holder verifies it.
- Forfeiture requires a decision under published rules and is never automatic.
- Paying deposits straight to the seller is **not recommended**, because a dishonest seller could keep them.

### 6.7 Closing, orders and quality

One locked transaction closes the auction, selects winners, converts stock holds and creates the orders. It can safely run twice.

**Linking to orders [Code].** Every `Order` needs an `Offer`, and invoices, transport and screens read the product through it. Creating an already-accepted offer and round for each award keeps all of that working. Making the offer optional would affect many more files. Each winner gets a separate order.

**After delivery:**
1. The buyer accepts, or orders an inspection within the agreed period.
2. Results are compared with the certificate and the agreed tolerances.
3. A difference beyond tolerance opens a quality case and blocks order completion.
4. The seller responds. Either side may request independent verification from a different laboratory.
5. An authorised administrator decides: accept, adjust by agreement, or void the award.

A complaint alone never disqualifies stock.

**Data:** `auctions`, `auction_participants`, `auction_bids`, `auction_events`, `auction_deposits`, `auction_awards`, `lot_certificates`, `quality_cases`, `quality_case_evidence`.

**API and screens:** `/auctions`, `/auctions/:id`, bids, deposits, awards and cases; public list, live screen, auction tabs in both portals, and an admin section.

### 6.8 Regulation

The Punjab Agricultural Marketing Regulatory Authority Act 2018 defines a "virtual market" as a web-based platform for trading agricultural produce. Section 14 requires registration to operate one [Verified, on a law firm's copy of the Act]. Penalties may include fines and imprisonment [Reported].

**This may apply to eAuction and possibly to the existing marketplace. Get legal advice before public launch.** Other provinces were not researched.

### 6.9 Risks

| Risk | Control |
|---|---|
| Seller bids on own auction | Block the same user, CNIC, NTN, phone or bank account, and flag patterns |
| Collusion | Hidden identities, activity review |
| Last-second bidding | Optional extension |
| Winner does not pay | Deposit, default record, suspension |
| Substituted goods | Laboratory sampling, sealed samples, inspection |

### 6.10 Main tests

- 50 simultaneous bids give one leader and no lost bids.
- Bids at, just before and just after closing.
- Extension limits, and the closing job running twice.
- Awards never exceed the quantity available.
- Expired, revoked or wrong-lot certificates block activation.
- Pledged stock cannot be auctioned.
- Cancellation releases every hold.
- Quality cases: within tolerance, beyond tolerance, and unverified.

---

## 7. eInsurance (M3)

### 7.1 Market practice

| Source | Finding | Status |
|---|---|---|
| Adamjee | Crop cover protects bank **production loans** to farmers against flood, drought, excess rain, hail, frost, locusts, disease and insects. Also offers livestock cover. | [Verified] |
| State Bank scheme | Crop Loan Insurance Scheme Plus dates from April 2026. Premium is 2% per crop per season. A claim trigger is a yield loss above 50% at tehsil level. | [Reported] |
| Marine cargo cover | Policies commonly use Institute Cargo Clauses. Takaful wording can exclude theft by the carrier or its staff. | [Reported] |
| IGI, SGI | Both supplied pages refused access. | Not verified |

Two consequences for the design:
- Crop cover is often linked to loans and **area-wide** triggers, so claims must support both individual loss and declared-area events.
- Theft by the carrier may be excluded, so exclusions must be shown before purchase.

### 7.2 Regulation

Insurance agents, brokers and surveyors are regulated under Part XIII of the Insurance Ordinance 2000 [Reported]. We could not confirm the exact rules for a comparison marketplace. SECP's 2025 directive mentions web aggregators, but for **life insurance savings products** [Reported].

**[Recommendation]** Get written advice from SECP or a lawyer before launch on whether AgriConnect needs a licence, and whether it may charge commission. Do not charge commission until then.

**Existing concern:** the current storage insurance presents the warehouse as provider and issues a policy number without payment. A warehouse is unlikely to be a licensed insurer. This also needs advice, even if M3 is delayed.

### 7.3 Roles and process

| Role | Can do |
|---|---|
| Any approved user | Request quotations, apply, report payment, claim |
| Insurer staff | Products, quotations, underwriting, policies, claims |
| Bank | See the status of policies linked to its loans |
| Administrator | Approve insurers and monitor. **Cannot decide claims.** |

```
Quotation: REQUESTED → INFO_REQUESTED → QUOTED → SELECTED | DECLINED | EXPIRED
Policy:    APPLIED → UNDERWRITING → PAYMENT_DUE → PAYMENT_REPORTED → ACTIVE
           → EXPIRED | CANCELLED
Claim:     SUBMITTED → UNDER_REVIEW ⇄ INFO_REQUESTED → ASSESSMENT
           → APPROVED | PARTIALLY_APPROVED | REJECTED → SETTLED
```

- A policy is active only when the insurer verifies payment **and** uploads the policy with its own number. AgriConnect never generates policy numbers.
- Users may request quotations from several insurers and compare premium, tax, fees, deductible, total and exclusions side by side.
- Settlement is recorded by the insurer with a payment reference.

### 7.4 What each category links to

| Category | Links to | Existing data |
|---|---|---|
| Crop | Farm, crop, area, season, expected yield | Profile has farm size, location and crops. A new `farm_plots` table is needed. |
| Transport | `TransportRequest` | Route, cargo, vehicle and transporter exist. Declared value is new. |
| Warehouse | `WarehouseReceipt` and stock ledger | Quantity, value and storage period exist |

Transport cover must start before dispatch. Duplicate cover on the same stock and period is refused unless the insurer's product allows it.

### 7.5 Data, API and screens

- **Tables:** `insurance_products` (versioned), `insurance_quote_requests`, `insurance_quotes`, `insurance_policies`, `insurance_payments`, `insurance_claims`, `insurance_claim_events`, `insurance_documents`, `farm_plots`.
- **Routes:** `/insurance/*` for users, `/insurer/*` for insurers, `/insurance/admin/*` for monitoring.
- **Screens:** `/insurance`, a policies and claims tab in the user portals, `/insurer-portal`, and an admin section.
- **Old records:** `storage_insurance` stays visible and is labelled as an older warehouse arrangement.

### 7.6 Outside systems, risks and tests

No insurer connection exists, so M3 uses a clearly labelled manual insurer workflow.

| Risk | Control |
|---|---|
| Buying cover after a loss | Start-date rules, insurer confirmation, incident date check |
| False or duplicate claims | One open claim per incident, linked warehouse and transport records |
| Overvalued goods | Compare with the reference price and flag differences |
| Expired insurer licence | Licence expiry blocks new business |

**Main tests:** unapproved insurer cannot publish; unpaid policy is never active; duplicate cover is refused; claim outside the policy period is refused; administrator cannot approve a claim; another insurer cannot see the quotation; loan-required cover sends expiry alerts.

---

## 8. e-Rice Analyzer (M4)

### 8.1 Current position

You said you will provide the application, so **no analyzer file was opened**. File names on this computer suggest several versions, including:
- `Desktop\Rice-Analyzer\RiceAnalyzer_v21.html`
- `Desktop\RiceAnalyzer_v7.html`
- `Downloads\RA v36 - rice image .html`
- many `RiceAnalyzer_v13…` files in Downloads

Please confirm which is current. The integration method below is provisional until it is inspected.

### 8.2 Market practice

| Source | Finding | Status |
|---|---|---|
| rice.ag scanner | Runs in the browser. Needs a reference coin for millimetre measurements; without one, results are relative. States it does not replace laboratory grading. | [Verified] |
| QualySense | Uses a dedicated machine. Also measures protein and moisture. | [Verified] |
| C-DAC Annadarpan | Page timed out. | Not verified |

Two lessons: image size calibration matters, and an ordinary photograph should not be presented as measuring moisture.

### 8.3 What to inspect

Where processing happens; outside services and exposed keys; third-party libraries and licences; image size limits; calibration method; measurements and units; PDF creation; camera permissions; and use of browser storage.

### 8.4 Integration options

| Option | Use when | Notes |
|---|---|---|
| **A. Embed in a sandboxed frame** (likely) | It runs entirely in the browser | Keeps the engine unchanged. Results pass to AgriConnect by a checked message. No second login. |
| B. API | The engine runs, or must run, on a server | Results are harder to alter |
| C. Separate hosted application | It has its own backend | Needs secure sign-on |

Any private key found in the file must move to the backend and be replaced.

**Limitation of option A:** results calculated in the browser can be altered by the user. They must always be labelled indicative and never used for automatic decisions.

### 8.5 Process, data and screens

**Users:** any approved user can scan. Buyers see a report only when its owner links it to a listing or auction.

**Process:** choose sample type, upload or capture, analyse, review, save, download, then optionally link to a listing or request a laboratory test.

**Data:** `rice_scans` with number, user, sample, crop and variety, analyzer version, calibration details, results, image, report and deletion date; and `rice_scan_links` for listings and auctions.

**API and screens:** `/rice-scans` routes; `/rice-analyzer`, scan history, and an indicative panel on product pages.

**Rules:**
- Every screen and PDF says: *"Digital image assessment. Indicative only. Not a laboratory certificate."*
- Scans are stored apart from laboratory reports, so one can never satisfy the auction certificate rule.
- Only measurements the analyzer actually produces are saved.
- Image retention is an administrator setting. The owner must choose the period.

**Risks:** misleading reports, altered results, private location data inside photos, and unsafe third-party code. Controls are labelling, version recording, removing photo metadata, and the sandbox.

**Main tests:** unsupported or oversized files; missing calibration; another user's scan; altered messages from the frame; scan refused as an auction certificate; expired images removed while permitted results remain.

---

## 9. Cross-service rules

| Situation | Rule |
|---|---|
| Loan and auction | Pledged stock cannot be auctioned. A bank-approved sale to repay the loan could be added later. |
| Loan and insurance | If a bank requires cover, disbursement waits for an active policy that lasts to maturity. |
| Insurance expires during a loan | Borrower and bank are alerted. The loan is not changed automatically. |
| Auction and warehouse | One hold moves from auction to award to delivery. The buyer needs a gate-out authorisation. |
| Auction and transport | Uses the existing order-linked transport request |
| Auction and insurance | Winner can insure the order's shipment |
| Storage expires during a loan or auction | Warehouse, owner and bank are alerted. Goods are not released. |

**Notifications.** Add types for auctions, insurance and scans. Financial notices cannot be muted. Update `ROUTE_TABS`, entity types and the frontend deep-link lists together, and fix FE-1 (transport links) by M2. "New bid" alerts need grouping to avoid flooding users.

**Admin.** Add Institutions, Auctions and Insurance sections. Banks and insurers keep all commercial decisions.

---

## 10. Delivery plan

| Milestone | Contents | Depends on |
|---|---|---|
| M1 | Fix A1 to A6 and A11, stock ledger, institutions, scheduled jobs, eLoan | D1 to D6 |
| M2 | Lot certificates, auctions, live updates, deposits, quality cases | M1, D7 to D10 |
| M3 | Insurers, quotations, policies, claims, loan insurance condition | M1, D11 |
| M4 | Analyzer | D12 |
| M5 | Remaining links, full regression, security review, release plan | All |

M1 is the largest because later services rely on it. Each milestone ends with a handover and waits for your review.

**Migrations.** All are additive. Suggested groups: M1 has stock ledger, institutions, loans and backfill. M2 has certificates, auctions and quality cases. M3 has insurance. M4 has scans. They will be held for one controlled release as you prefer. The M1 backfill is the highest risk, so it needs a rehearsal on a copy of production data and a backup.

**Release.** Backend first, with each service behind an administrator switch that is **off** by default. Then the frontend. Turning a switch off hides the service without a rollback.

**Before real users:** working OTP delivery, OTP test mode off, legal advice on auctions and insurance, and at least one real approved bank and insurer.

---

## 11. Test baseline

Run locally on 31 December 2026 with a dummy database address. No database was contacted.

| Check | Backend | Frontend |
|---|---|---|
| Unit tests | 1,146 passed, 1 skipped, **1 failed** | 398 passed |
| Type check | Passed | Not applicable |
| Lint | 0 errors, 19 warnings | 0 errors, 10 warnings |
| Integration tests | Not run during M0 | None exist |
| Build | Not run | Not run |

The failure is in `logging.spec.ts`. The test checks that a randomly generated ID does not contain "bad", and this run's ID happened to. It is an unreliable test, not a product fault.

---

## 12. Sources

**Read directly**
- HBL: https://www.hbl.com/business/agriculture-banking/ewr-financing
- BankIslami: https://bankislami.com.pk/electronic-warehouse-receipt-financing-ewrf/
- Mobilink Bank: https://mobilinkbank.com/loans/electronic-warehouse-receipt
- Profit: https://profit.pakistantoday.com.pk/2026/06/18/can-electronic-warehouses-change-how-pakistani-farmers-sell-their-crops
- AgriBazaar FAQ: https://m.agribazaar.com/faq.html
- AgriBazaar terms (auction section seen only as a summary): https://m.agribazaar.com/terms-of-use.html
- Punjab Act 2018, law firm copy (later sections seen only as a summary): https://shoukatlawassociatesdgkhan.blogspot.com/2020/09/the-punjab-agricultural-marketing.html
- Adamjee: https://www.adamjeeinsurance.com/agriculture-insurance
- QualySense: https://www.qualysense.com/rice
- rice.ag: https://rice.ag/en/scanner/

**Seen only in search results**
- SECP collateral management regulations: https://www.secp.gov.pk/document/collateral-management-companies-regulations-2019-updated-till-november-30-2022/
- State Bank crop insurance terms: https://www.sbp.org.pk/acd/2026/CL1-Term-Sheet.pdf
- SECP insurance brokers: https://www.secp.gov.pk/licensing/insurance-companies-licensing/insurance-brokers/
- SECP 2025 online sales directive: https://propakistani.pk/2025/03/13/secp-facilitates-sale-of-life-insurance-savings-products-via-technology-based-distribution-channels/
- Secured transactions registry: https://www.sbp.org.pk/circulars/ih-smefd-circular-no-08-of-2020
- Inland cargo exclusion wording: https://jubileegeneral.com.pk/corporate/uploads/pdf/Carriers-Breach-of-Trust-Exclusion-Clause-takaful.pdf
- NAFED auction notice: https://www.nafed-india.com/sites/default/files/2026-01/20260112100841.doc

**Could not be read:** Bank of Punjab, HBL key facts PDF, ITC MAARS, IGI, SGI and C-DAC.

This document is not legal, financial or Shariah advice.
