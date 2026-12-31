# M3 handover: eInsurance

**Date:** 31 December 2026 · **Status:** built and tested locally, approved by the owner
**Branches:** `feat/m3-einsurance` in both repositories, created from M2. Committed locally; not pushed or deployed.
**Design:** [M0_SYSTEM_AUDIT_AND_DESIGN.md](M0_SYSTEM_AUDIT_AND_DESIGN.md) · **Previous milestone:** [M2_EAUCTION_HANDOVER.md](M2_EAUCTION_HANDOVER.md)

eInsurance is **off** after deployment. An administrator turns it on in Admin → eInsurance → Settings.
The AgriConnect processing fee has its own switch there and is also off.

## Owner's decisions

| Decision | How it was built |
|---|---|
| Warehouses stop selling their own insurance once eInsurance is on | The server refuses new sales, including with a booking. Existing cover stays on record until it ends |
| A platform processing fee, not a commission, with an off switch | One fixed rupee amount per issued policy, never a percentage of the premium |

**How the fee works**
- The customer sees it separately from the premium, tax and insurer's fees before applying.
- It becomes due only when the policy is issued. Changing or stopping it does not affect applications already sent.
- The customer pays AgriConnect outside the platform and enters a reference. An administrator marks it received or waives it.
- An unpaid fee never affects cover or claims. The insurer does not see it.

**Calling it a processing fee may not change how SECP treats it.** Get written advice before turning it on.

## 1. Requirements completed

| Requirement | Result |
|---|---|
| Crop, transport and warehouse insurance | Done |
| Insurer registration, documents, approval, staff and portal | Done, sharing the bank registration process |
| Products with cover, exclusions, limits, regions, goods and documents | Done. Nothing is preset; each insurer enters its own terms |
| Compare products, ask up to 5 insurers, compare quotations | Done. Every quotation is written by the insurer |
| Link a warehouse receipt, transport booking or farm plot | Done |
| Premium, tax, fees, deductible and total shown separately | Done |
| Payment through a verified manual process | Done. Only the insurer confirms premiums |
| Policy document and customer dashboard | Done |
| No double insurance unless permitted | Done. Both products must allow it |
| Claims from submission to settlement | Done. The customer can also confirm receiving the money |
| Administrators cannot decide claims | Done. No such route or button exists |
| Bank can require insurance; policy linked to the loan; expiry notices | Done |
| Insurance for an auctioned or ordered shipment | Done through the transport booking |
| Complaints | Done. An addition to the brief |

## 2. Features implemented

**Buying cover**
1. The customer chooses the goods, dates and insurers, and agrees to share the details.
2. Each insurer asks a question, declines or sends a quotation.
3. The customer reads the cover and applies for one quotation. The others close.
4. The insurer accepts the application. Only then does the customer see how to pay.
5. The customer reports the payment. The insurer confirms it or says it has not arrived.
6. The insurer uploads its policy. **Cover exists only from this step.**

**Claiming**
1. The customer reports the incident, with photographs and documents.
2. The insurer reviews it, asks questions, arranges an assessment and records the assessed loss.
3. A different approver or manager approves it in full, in part or refuses it, with a reason.
4. The insurer pays the customer directly and records the reference.

**Loans:** a bank can rely on a linked policy or record an outside policy with its last day. It is told when cover ends or is cancelled.

## 3. Backend changes
- New module `src/insurance`: products, quotations, policies, claims, complaints, configuration, dashboards and hourly jobs.
- `src/institutions` now serves banks and insurers. Public registration accepts the `INSURANCE` role.
- `src/loans`: loans can link a policy. **Recording insurance at disbursement now also needs the policy's last day.**
- `src/warehouse`: refuses its own insurance sales while eInsurance is on.
- Settings, website text, notification links and document numbers were extended.

## 4. Frontend changes
- New pages `/insurance` (public products and "My insurance") and `/insurer-portal`.
- New "eInsurance" section for administrators. "Banks" is now "Banks and insurers".
- Links to eInsurance from loans, warehouse receipts and booked transport.
- Shared step form: an error on a long form now scrolls into view. Before, a phone user could miss it. This affects every form that uses it.

## 5. Database changes

| Existing table | Change |
|---|---|
| `loans` | Optional link to a policy, and the insurance end date |
| Enum | `INSURANCE_UPDATE` notification |

New tables: `farm_plots`, `insurance_products`, `insurance_quote_requests`, `insurance_quotes`, `insurance_policies`, `insurance_payments`, `insurance_claims`, `insurance_documents`, `insurance_events`, `insurance_complaints`.

Triggers keep history and documents permanent, freeze issued policies and settled claims, and refuse active cover without a confirmed payment and policy. They exist only in the migration, not in `schema.prisma`.

## 6. Prisma migrations created
`20270104100000_m3_insurance`. It deletes and rewrites nothing. It takes short locks on the existing tables it links to: `loans`, `users`, `institutions`, `warehouse_receipts`, `transport_requests` and `loan_applications`.

**Four migrations are now waiting for one controlled release:** two from M1, one from M2 and this one.

## 7. API endpoints

| Group | Routes under `/api/v1` |
|---|---|
| Public | `GET /insurance/products` |
| Customers | `/insurance/my`, `/subjects/:category`, `/plots`, `/requests`, `/quotes/:id`, `/policies/:id`, `/claims/:id`, `/documents/:id/url` and their actions |
| Insurers | `/insurer/overview`, `/products`, `/quotes`, `/policies`, `/claims`, `/complaints` and their actions |
| Administrator | `/insurance/admin/overview`, `/config`, `/policies/:id`, `/policies/:id/fee`, `/claims/:id`, `/complaints/:id/resolve`, `PUT /settings/admin/einsurance` |
| Modified | `/institutions/*` accepts insurers, new `PUT /bank/loans/:id/insurance`, loan responses add policy details, `/auth/register` accepts `INSURANCE` |

## 8. Roles and permissions changed
`INSURANCE` already existed; it now has a portal. The full table is in [PERMISSIONS_MATRIX.md](../PERMISSIONS_MATRIX.md).

| Role | Access |
|---|---|
| Insurer manager | Everything for the company, including products and staff |
| Insurer approver | Quote, accept, confirm payments, issue, approve claims |
| Insurer preparer | Read, ask questions, review claims and arrange assessments |
| Administrator | Approve and suspend insurers, manage the fee, close complaints. Reads policies and claims |
| Moderator, warehouse, transporter | No eInsurance management or purchase |

The person who recorded an assessment cannot approve that claim.

## 9 and 10. Tests performed and results

| Check | Result |
|---|---|
| Backend unit tests | 1,308 passed, 1 skipped |
| Database tests | 103 passed: 14 insurance, 17 eLoan, 72 other |
| Full insurance journey on the running backend | 237 of 237 checks passed |
| eLoan and eAuction journeys, repeated | 155 of 155 and 247 of 247 checks passed |
| Frontend tests | 452 passed |
| Type check, lint | Passed. 0 errors, and only warnings that existed before |
| Builds | Both succeed |

**Covered by the tests:** all three categories, wrong users, unapproved users, rival insurers, missing and partial payments, double insurance, changed quotations, fee on and off, claims outside the cover, cancellation, refunds, suspension and loans that require insurance.

**Checked by hand on screen:** buying cover from request to issued policy, a claim from report to payment, the insurer and administrator screens, and the main customer and claim screens at phone size.
**Not checked by hand:** crop and transport requests, company registration, creating a product, complaints, paying or waiving the fee, and the bank's insurance form. Automated tests cover the rules behind these.

**Faults found and fixed during the screen check**
- Large amounts ran out of their summary cards.
- Form errors could be hidden below the visible part of a long form.
- Cover started today by default, so insurers had no time to answer. It now starts a week ahead, and the customer can change it.

## 11. Outstanding issues
- **Legal:** I could not confirm whether an insurance marketplace, or its fee, needs an SECP licence. Get written advice before any real policy is offered.
- **OTP delivery (BE-3)** is still missing and is needed before launch.
- **PostgreSQL 16:** tests ran on version 18. Repeat the database tests on 16 before release.
- Live auction updates are still untested through Railway.

## 12. Known limitations
- AgriConnect does not check that an uploaded policy is genuine. It relies on approving the insurer.
- A claim needs two people at the insurer: one to assess and one to approve.
- Quotations must be answered before cover starts.
- Transport cover cannot start after the goods leave.
- Farm plots are declared by the customer. AgriConnect does not verify ownership or area.
- Policies are not renewed automatically. The customer asks for a new quotation.
- Insurance bought outside AgriConnect cannot be detected.

## 13. Dependencies on external providers
- At least one licensed insurer willing to use the portal. None has been approached.
- No new third-party service or package.

## 14. Deployment requirements
1. Obtain approval for each of the four waiting migrations, then back up the database and confirm it can be restored.
2. Deploy the backend first. Deploying it may run the migrations automatically.
3. Check `/api/v1/health/ready` and the logs, then deploy the frontend.
4. Leave eInsurance and its fee off.
5. Smoke-test login, marketplace, offers, orders, warehouse, transport and loans.
6. Approve an insurer, then turn eInsurance on only after legal advice.

No new environment variable is needed. A code rollback does not undo the migrations.

## 15. Exact next steps
1. Done: the owner approved M3.
2. M3 is committed locally on `feat/m3-einsurance`. Pushing and releasing need separate approval.
3. Before M4, the owner sends the correct Rice Analyzer file (D12).
