# M1 handover: stock ledger and eLoan

**Date:** 31 December 2026 · **Status:** built and tested locally, waiting for the owner's review
**Branches:** `feat/m1-eloan` in both repositories. Nothing is committed, pushed or deployed.
**Design:** [M0_SYSTEM_AUDIT_AND_DESIGN.md](M0_SYSTEM_AUDIT_AND_DESIGN.md)

eLoan is **off** after deployment. An administrator turns it on in Admin → Settings.

## 1. Requirements completed

| Requirement | Result |
|---|---|
| Bank registration, licences, admin approval, suspension | Done |
| Bank-defined loan products, conventional and Islamic | Done. Nothing is hardcoded |
| Farmer and trader applications against stored goods | Done |
| Indicative amount from stock, price, bank percentage and existing holds | Done, calculated by the server |
| Same goods never pledged twice | Done, enforced by the database |
| Review, more information, approve or reject, agreement, disbursement, active | Done |
| Approval is not disbursement | Done. Two different bank staff record a disbursement |
| Borrower dashboard and loan detail | Done |
| Bullet, instalment and bank-defined schedules | Done |
| Reminders, due and overdue notices | Done, checked hourly |
| Payment counted only after the bank verifies it | Done |
| Settlement, pledge release, warehouse confirmation, PDF statement | Done |
| Partial release, only if the bank authorises it and the rest covers the debt | Done |
| Admin monitoring, disputes, audit | Done. Administrators cannot change loan terms or payments |
| M0 stock problems A1 to A6 and A11 | Fixed |

## 2. Features implemented

**The loan journey**
1. A bank registers, uploads its licence and is approved by an administrator.
2. A bank manager publishes a product.
3. A farmer or trader picks a product and a warehouse receipt, sees the most they may borrow, and submits. The goods go on hold immediately.
4. The bank reviews, asks for information, then approves or rejects. It can approve a lower amount.
5. The bank uploads the agreement and the borrower accepts it.
6. The warehouse confirms that it holds the goods.
7. One bank employee enters the disbursement and a different one confirms it. Only then is the loan active.
8. The borrower reports payments with proof. The balance changes only when the bank verifies them.
9. When nothing is outstanding, two bank employees settle the loan and the bank releases the pledge.
10. The warehouse confirms the release. The goods are free, and the borrower can download the statement.

**Bank staff roles**

| Role | May do |
|---|---|
| Preparer | Review, ask for information, upload documents, enter payments and disbursements |
| Approver | The above, plus approve, reject and confirm what someone else entered |
| Manager | The above, plus products, bank details and staff |

**Stock problems fixed (from M0)**

| Ref | Fix |
|---|---|
| A1, A2, A3 | One stock ledger. Loans and gate-outs lock the same receipt, so they cannot both succeed |
| A4 | A listing can be linked to a receipt. Pledged goods cannot be listed, and two listings cannot offer the same goods |
| A5 | The warehouse only reports an old lien clearance. AgriConnect staff record it, with an audit entry |
| A6 | The weighed quantity is validated on the server |
| A11 | Invented "Bank Partners" and rates removed from the public warehouse page |

## 3. Backend changes

| Area | Change |
|---|---|
| `src/stock` | New ledger: received, released, on hold, available |
| `src/institutions` | New: banks, documents, staff, approval. Insurers can reuse it in M3 |
| `src/loans` | New: products, applications, loans, pledges, reminders |
| `src/warehouse`, `src/products`, `src/offers` | Use the ledger. New applications through the old lien form are refused while eLoan is on |
| `src/settings` | On/off switch for eLoan |
| `src/common/storage` | A wrong file type now returns a clear 400 message. It was a 500 error on every upload in the product |
| `src/common/pdf` | Settlement statements are no longer labelled as invoices |

One new package: `@nestjs/schedule`.

## 4. Frontend changes

| Screen | Change |
|---|---|
| `/loans` | New public page: compare products and apply |
| `/bank-portal` | New: Overview, Applications, Loans, Products, Bank and staff |
| Seller portal | New Loans tab for farmers and traders. Optional warehouse receipt on a new listing |
| Warehouse portal | New Bank Pledges tab |
| Admin portal | New Banks and eLoan sections, administrators only |
| Registration and menu | Bank account type; eLoan under Services |

## 5. Database changes

- 18 new tables for stock, institutions and loans.
- New optional columns: `products.receiptId`, warehouse accreditation, and `warehouse_receipts.externalEwrNumber`.
- The database itself prevents two live pledges on one receipt and repeated payment references.
- The database also refuses changes to approved terms, confirmed disbursements, payment details, the loan ledger and stock movements.

## 6. Prisma migrations created

| Migration | What it does |
|---|---|
| `20270102100000_m1_stock_institutions_eloan` | Adds tables, columns, rules and triggers. Drops nothing |
| `20270102110000_m1_stock_backfill` | Copies existing receipts and gate-out passes into the ledger. Changes no existing row |

- **Locking:** adding foreign keys briefly locks `products` and the warehouse tables. Deploy at a quiet time.
- **After the backfill:** receipts that released more than they received appear in Admin → eLoan → Stock problems. They cannot be pledged or released until someone resolves them.

## 7. API endpoints

All are under `/api/v1`. The complete list with access rules is in [PERMISSIONS_MATRIX.md](../PERMISSIONS_MATRIX.md).

| Group | Used by | Covers |
|---|---|---|
| `/institutions/my…` | Bank | Details, documents, staff, submission |
| `/institutions/admin…` | Admin | List, review documents, approve, suspend |
| `/loans/products` | Public | Published products |
| `/loans…` | Farmer, trader | Eligibility, applications, documents, payments, disputes, statement |
| `/bank…` | Bank | Products, applications, identity details, loans, payments, settlement, release |
| `/warehouse-pledges…` | Warehouse | Pledges, confirmation, release, EWR number |
| `/loans-admin…` | Admin | Overview, disputes, accreditation |
| `/stock…` | Admin and permitted users | Receipt position, inconsistencies |
| `/settings/admin/eloan` | Admin | On/off switch |

**Changed:** product creation accepts an optional `receiptId`; the warehouse lien clearance now records a report only.

## 8. Roles and permissions changed

- `BANK` can now register publicly. It needs normal account approval **and** approval of the bank.
- `INSURANCE` still cannot register publicly. That is part of M3.
- Banks see only their own applications and loans. Viewing a borrower's identity details needs their consent and is recorded.
- Warehouses do not see loan amounts.
- Moderators have no access to Banks or eLoan.

## 9 and 10. Tests performed and results

| Check | Result |
|---|---|
| Backend unit tests | 1,196 passed, 1 skipped (the matrix writer) |
| Database tests, eLoan | 17 passed |
| Database tests, everything else | 52 passed |
| Complete journey over HTTP, built backend | 155 of 155 checks passed |
| Frontend tests | 413 passed |
| Lint | 0 errors; 19 backend and 10 frontend warnings |
| Production builds | Both succeed |
| Migrations | Apply cleanly to an empty database; backfill rehearsed on sample older data |

- **Covered by the tests:** wrong users, simultaneous requests, rejected and excess payments, partial release and settlement.
- **Checked on screen:** the borrower form through to submission and a bank approval. The bank, warehouse and admin pages were opened, and the main borrower and bank screens were viewed at phone size.
- **Not checked on screen:** disbursement, payment, settlement and release. Those were tested over HTTP and through automated screen tests with a simulated API.
- **Database version:** tests ran on PostgreSQL 18. CLAUDE.md specifies version 16, so repeat the database tests there before release.
- **One slow-machine effect:** two transport tests timed out while a build ran at the same time. They passed alone and in a full rerun.

**Problems the final journey found, now fixed**
1. Two listings could offer the same stored goods.
2. A wrong file type returned a server error.
3. The settlement statement showed "Invoice number" and "Amount due".
4. Asking for another person's statement gave a confusing message.

## 11. Outstanding issues

- No bank has confirmed that it accepts AgriConnect receipts as security.
- Legal advice is needed on the pledge, the agreement and electronic acceptance.
- OTP delivery is still missing (BE-3), and OTP dev mode must be off before launch.
- `logging.spec.ts` can fail at random when a generated ID contains "bad". This predates M1.

## 12. Known limitations

- Money moves outside AgriConnect. Banks verify every payment by hand.
- Default is recorded, but recovery and sale of the goods happen outside the platform.
- Insurance is only a policy reference until M3.
- Partly released goods can be collected, but not listed while the rest is pledged.
- A listing without a receipt cannot be checked against pledged goods. The seller only sees a warning.
- Goods are valued with the AgriConnect commodity price. A commodity without a price cannot be used.

## 13. Dependencies on external providers

None are new. Documents use the existing S3 storage. There is no bank, payment or electronic warehouse receipt integration.

## 14. Deployment requirements

1. Pushing `milestones-1-5` may deploy the backend and **run both migrations automatically**. Get approval for each migration first.
2. Check which earlier migrations are still pending in production.
3. Back up the database and confirm the backup can be restored.
4. Deploy the backend before the frontend.
5. Check `/api/v1/health/ready`, the logs, and Admin → eLoan → Stock problems.
6. Set commodity prices, approve at least one bank, then turn eLoan on.

No new environment variables. Rolling back the code does not undo the migrations. With eLoan off, the new tables are unused except the stock ledger, which warehouse and listing features always use.

## 15. Exact next steps

1. The owner reviews this milestone.
2. The owner approves committing both branches.
3. Speak to one bank about accepting AgriConnect receipts.
4. Answer the M2 decisions in section 1 of the M0 document, then approve M2 (eAuction).
