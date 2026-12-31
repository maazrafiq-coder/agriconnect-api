# Permissions matrix (generated)

Account states: **APPROVED** can transact. **SUBMITTED / RECOMMENDED / INFO_REQUESTED / REJECTED** hold a *limited* session: browse public listings, see account/KYC status, upload documents, answer admin clarifications. **PENDING** (OTP not verified) and suspended accounts have no session.

| Verb | Route | Module | Who may call |
|---|---|---|---|
| GET | `/admin-review/:type/:id` | AdminReview | Staff: ADMIN, MODERATOR |
| GET | `/audit/admin` | Audit | Staff: ADMIN |
| POST | `/auth/register` | Auth | Pre-login or own-account action (reviewed exception) |
| POST | `/auth/resend-otp` | Auth | Pre-login or own-account action (reviewed exception) |
| POST | `/auth/verify-otp` | Auth | Pre-login or own-account action (reviewed exception) |
| POST | `/auth/login` | Auth | Pre-login or own-account action (reviewed exception) |
| POST | `/auth/refresh` | Auth | Pre-login or own-account action (reviewed exception) |
| POST | `/auth/logout` | Auth | Pre-login or own-account action (reviewed exception) |
| POST | `/auth/kyc/submit` | Auth | Pre-login or own-account action (reviewed exception) |
| GET | `/auth/kyc/status` | Auth | Any logged-in session (read) |
| GET | `/auth/kyc/documents/:docId/signed-url` | Auth | Any logged-in session (read) |
| GET | `/auth/kyc/documents/file/:token` | Auth | Public / token |
| POST | `/auth/forgot-password` | Auth | Pre-login or own-account action (reviewed exception) |
| POST | `/auth/reset-password` | Auth | Pre-login or own-account action (reviewed exception) |
| GET | `/auth/me` | Auth | Any logged-in session (read) |
| POST | `/auth/change-password` | Auth | Pre-login or own-account action (reviewed exception) |
| POST | `/auth/deactivate-self` | Auth | Pre-login or own-account action (reviewed exception) |
| GET | `/auth/my-documents` | Auth | Any logged-in session (read) |
| GET | `/auth/my-activity` | Auth | Any logged-in session (read) |
| POST | `/auth/admin/create-user` | Auth | Staff: ADMIN |
| POST | `/auth/admin/:userId/reset-password` | Auth | Staff: ADMIN |
| POST | `/auth/moderator/:userId/recommend` | Auth | Staff: ADMIN, MODERATOR |
| GET | `/cities/` | Cities | Public / token |
| GET | `/cities/admin/all` | Cities | Staff: ADMIN |
| POST | `/cities/admin` | Cities | Staff: ADMIN |
| PATCH | `/cities/admin/:id` | Cities | Staff: ADMIN |
| PATCH | `/cities/admin/:id/deactivate` | Cities | Staff: ADMIN |
| PATCH | `/cities/admin/:id/reactivate` | Cities | Staff: ADMIN |
| GET | `/units/` | Units | Public / token |
| GET | `/units/buyer` | Units | Public / token |
| GET | `/units/convert` | Units | Public / token |
| GET | `/units/admin/all` | Units | Staff: ADMIN |
| POST | `/units/admin` | Units | Staff: ADMIN |
| PATCH | `/units/admin/:id` | Units | Staff: ADMIN |
| PATCH | `/units/admin/:id/deactivate` | Units | Staff: ADMIN |
| PATCH | `/units/admin/:id/reactivate` | Units | Staff: ADMIN |
| PATCH | `/units/admin/:id/make-base` | Units | Staff: ADMIN |
| GET | `/categories/` | Categories | Public / token |
| GET | `/categories/admin/all` | Categories | Staff: ADMIN |
| POST | `/categories/admin` | Categories | Staff: ADMIN |
| PATCH | `/categories/admin/:id` | Categories | Staff: ADMIN |
| PATCH | `/categories/admin/:id/deactivate` | Categories | Staff: ADMIN |
| PATCH | `/categories/admin/:id/reactivate` | Categories | Staff: ADMIN |
| GET | `/media/:entityType/:entityId` | Media | Public / token |
| POST | `/media/:entityType/:entityId` | Media | APPROVED account |
| PATCH | `/media/:id/set-primary` | Media | APPROVED account |
| DELETE | `/media/:id` | Media | APPROVED account |
| GET | `/notifications/` | Notifications | Any logged-in session (read) |
| GET | `/notifications/centre` | Notifications | Any logged-in session (read) |
| GET | `/notifications/preferences` | Notifications | Any logged-in session (read) |
| PUT | `/notifications/preferences` | Notifications | Pre-login or own-account action (reviewed exception) |
| DELETE | `/notifications/read` | Notifications | Pre-login or own-account action (reviewed exception) |
| GET | `/notifications/unread-count` | Notifications | Any logged-in session (read) |
| PATCH | `/notifications/read-all` | Notifications | Pre-login or own-account action (reviewed exception) |
| PATCH | `/notifications/:id/read` | Notifications | Pre-login or own-account action (reviewed exception) |
| PATCH | `/notifications/:id/unread` | Notifications | Pre-login or own-account action (reviewed exception) |
| DELETE | `/notifications/:id` | Notifications | Pre-login or own-account action (reviewed exception) |
| POST | `/offers/` | Offers | APPROVED account |
| POST | `/offers/terms/preview` | Offers | APPROVED account |
| GET | `/offers/received` | Offers | Any logged-in session (read) |
| GET | `/offers/sent` | Offers | Any logged-in session (read) |
| PATCH | `/offers/:id/accept` | Offers | APPROVED account |
| PATCH | `/offers/:id/accept-counter` | Offers | APPROVED account |
| PATCH | `/offers/:id/withdraw` | Offers | APPROVED account |
| PATCH | `/offers/:id/reject` | Offers | APPROVED account |
| PATCH | `/offers/:id/counter` | Offers | APPROVED account |
| POST | `/offers/:id/rounds` | Offers | APPROVED account |
| GET | `/offers/:id/rounds` | Offers | Any logged-in session (read) |
| GET | `/offers/:id/messages` | Offers | Any logged-in session (read) |
| POST | `/offers/:id/messages` | Offers | APPROVED account |
| GET | `/orders/` | Orders | Any logged-in session (read) |
| GET | `/orders/admin/summary` | Orders | Staff: ADMIN |
| GET | `/orders/admin` | Orders | Staff: ADMIN |
| GET | `/orders/:id/activity` | Orders | Any logged-in session (read) |
| GET | `/orders/:id` | Orders | Any logged-in session (read) |
| PATCH | `/orders/:id/status` | Orders | APPROVED account |
| POST | `/orders/:id/accept` | Orders | APPROVED account |
| POST | `/orders/:id/decline` | Orders | APPROVED account |
| PATCH | `/orders/admin/:id/resolve-dispute` | Orders | Staff: ADMIN |
| GET | `/invoices/my` | SellerInvoices | Any logged-in session (read) |
| GET | `/invoices/issued` | SellerInvoices | Any logged-in session (read) |
| GET | `/invoices/order/:orderId` | SellerInvoices | Any logged-in session (read) |
| GET | `/invoices/order/:orderId/preview` | SellerInvoices | APPROVED account |
| POST | `/invoices/order/:orderId` | SellerInvoices | APPROVED account |
| GET | `/invoices/:id` | SellerInvoices | Any logged-in session (read) |
| POST | `/invoices/:id/submit-payment` | SellerInvoices | APPROVED account |
| POST | `/invoices/:id/evidence` | SellerInvoices | APPROVED account |
| GET | `/invoices/:id/evidence` | SellerInvoices | Any logged-in session (read) |
| GET | `/invoices/:id/evidence/:evidenceId/url` | SellerInvoices | Any logged-in session (read) |
| DELETE | `/invoices/:id/evidence/:evidenceId` | SellerInvoices | APPROVED account |
| POST | `/invoices/:id/confirm-payment` | SellerInvoices | APPROVED account |
| POST | `/invoices/:id/reject-payment` | SellerInvoices | APPROVED account |
| POST | `/invoices/:id/void` | SellerInvoices | APPROVED account |
| POST | `/invoices/:id/replace` | SellerInvoices | APPROVED account |
| GET | `/products/` | Products | Public / token |
| GET | `/products/stage-options` | Products | Public / token |
| GET | `/products/my` | Products | Any logged-in session (read) |
| GET | `/products/saved` | Products | Any logged-in session (read) |
| DELETE | `/products/:id` | Products | APPROVED account |
| GET | `/products/seller/:sellerId` | Products | Public / token |
| GET | `/products/:id` | Products | Any logged-in session (read) |
| POST | `/products/` | Products | APPROVED account |
| PATCH | `/products/:id` | Products | APPROVED account |
| PATCH | `/products/:id/status` | Products | APPROVED account |
| POST | `/products/:id/media` | Products | APPROVED account |
| PATCH | `/products/media/:mediaId/set-primary` | Products | APPROVED account |
| DELETE | `/products/media/:mediaId` | Products | APPROVED account |
| POST | `/products/:id/save` | Products | Pre-login or own-account action (reviewed exception) |
| GET | `/products/admin/all` | Products | Staff: ADMIN |
| PATCH | `/products/admin/:id/approve` | Products | Staff: ADMIN |
| PATCH | `/products/admin/:id/reject` | Products | Staff: ADMIN |
| PATCH | `/products/admin/:id/remove` | Products | Staff: ADMIN |
| PATCH | `/products/admin/:id/restore` | Products | Staff: ADMIN |
| POST | `/review/clarifications` | Review | Staff: ADMIN, MODERATOR |
| GET | `/review/clarifications` | Review | Any logged-in session (read) |
| GET | `/review/clarifications/my/kyc` | Review | Any logged-in session (read) |
| GET | `/review/clarifications/my/provider/:subjectType` | Review | Any logged-in session (read) |
| POST | `/review/clarifications/:id/respond` | Review | Pre-login or own-account action (reviewed exception) |
| PATCH | `/review/clarifications/:id/resolve` | Review | Staff: ADMIN, MODERATOR |
| GET | `/review/clarifications/:id/attachments/:attId/signed-url` | Review | Any logged-in session (read) |
| GET | `/review/clarifications/attachments/file/:token` | Review | Public / token |
| GET | `/settings/admin/` | Settings | Staff: ADMIN |
| PUT | `/settings/admin/platform-fee` | Settings | Staff: ADMIN |
| PUT | `/settings/admin/order-acceptance` | Settings | Staff: ADMIN |
| PUT | `/settings/admin/commodity-prices` | Settings | Staff: ADMIN |
| DELETE | `/settings/admin/commodity-prices/:commodity` | Settings | Staff: ADMIN |
| GET | `/testing/agencies` | Testing | Public / token |
| GET | `/testing/agencies/:userId` | Testing | Public / token |
| POST | `/testing/register` | Testing | APPROVED account |
| GET | `/testing/my-agency` | Testing | Any logged-in session (read) |
| PATCH | `/testing/my-agency` | Testing | APPROVED account |
| POST | `/testing/requests` | Testing | APPROVED account |
| GET | `/testing/product-options/:productId` | Testing | Any logged-in session (read) |
| POST | `/testing/requests/for-product` | Testing | APPROVED account |
| POST | `/testing/requests/:id/cancel` | Testing | APPROVED account |
| GET | `/testing/lab/requests/:id/quote-draft` | Testing | Staff: TESTING_AGENCY |
| POST | `/testing/lab/requests/:id/quote` | Testing | APPROVED account |
| POST | `/testing/lab/requests/:id/decline` | Testing | APPROVED account |
| POST | `/testing/lab/requests/:id/sample-method` | Testing | APPROVED account |
| POST | `/testing/requests/:id/quote/approve` | Testing | APPROVED account |
| POST | `/testing/requests/:id/quote/reject` | Testing | APPROVED account |
| POST | `/testing/lab/requests/:id/results` | Testing | APPROVED account |
| POST | `/testing/requests/:id/share` | Testing | APPROVED account |
| GET | `/testing/requests/:id/quotes` | Testing | Any logged-in session (read) |
| GET | `/testing/requests/:id/history` | Testing | Any logged-in session (read) |
| GET | `/testing/seller/requests` | Testing | Staff: FARMER, TRADER, MILLER, EXPORTER |
| GET | `/testing/seller/requests/:id` | Testing | Staff: FARMER, TRADER, MILLER, EXPORTER |
| POST | `/testing/seller/requests/:id/accept` | Testing | APPROVED account |
| POST | `/testing/seller/requests/:id/reject` | Testing | APPROVED account |
| GET | `/testing/requests/my` | Testing | Any logged-in session (read) |
| PATCH | `/testing/requests/:id/status` | Testing | APPROVED account |
| POST | `/testing/requests/:id/report` | Testing | APPROVED account |
| POST | `/testing/requests/:id/report-file` | Testing | APPROVED account |
| GET | `/testing/requests/:id/reports` | Testing | Any logged-in session (read) |
| GET | `/testing/requests/:id/reports/:version/file` | Testing | Any logged-in session (read) |
| POST | `/testing/lab/requests/:id/report/corrections` | Testing | APPROVED account |
| GET | `/testing/requests/:id/report-file` | Testing | Any logged-in session (read) |
| GET | `/testing/admin/all` | Testing | Staff: ADMIN |
| PATCH | `/testing/admin/:id/active` | Testing | Staff: ADMIN |
| PATCH | `/testing/admin/:id/verify` | Testing | Staff: ADMIN |
| GET | `/transport/providers` | Transport | Public / token |
| GET | `/transport/providers/:userId` | Transport | Public / token |
| POST | `/transport/register` | Transport | APPROVED account |
| GET | `/transport/my-provider` | Transport | Any logged-in session (read) |
| PATCH | `/transport/my-provider` | Transport | APPROVED account |
| POST | `/transport/requests` | Transport | APPROVED account |
| POST | `/transport/book` | Transport | APPROVED account |
| GET | `/transport/admin/all` | Transport | Staff: ADMIN |
| PATCH | `/transport/admin/:id/active` | Transport | Staff: ADMIN |
| PATCH | `/transport/admin/:id/verify` | Transport | Staff: ADMIN |
| GET | `/users/profile` | Users | Any logged-in session (read) |
| PATCH | `/users/profile` | Users | Pre-login or own-account action (reviewed exception) |
| GET | `/users/:id` | Users | Public / token |
| GET | `/users/admin/list` | Users | Staff: ADMIN, MODERATOR |
| GET | `/users/admin/:id/detail` | Users | Staff: ADMIN, MODERATOR |
| PATCH | `/users/admin/:id/kyc` | Users | Staff: ADMIN |
| PATCH | `/users/admin/:id/active` | Users | Staff: ADMIN |
| GET | `/warehouse/` | Warehouse | Public / token |
| GET | `/warehouse/:id` | Warehouse | Public / token |
| POST | `/warehouse/register` | Warehouse | APPROVED account |
| PATCH | `/warehouse/:id` | Warehouse | APPROVED account |
| GET | `/warehouse/:id/quote` | Warehouse | Public / token |
| POST | `/warehouse/book` | Warehouse | APPROVED account |
| GET | `/warehouse/bookings/my` | Warehouse | Any logged-in session (read) |
| GET | `/warehouse/bookings/:id` | Warehouse | Any logged-in session (read) |
| GET | `/warehouse/bookings/:id/messages` | Warehouse | Any logged-in session (read) |
| POST | `/warehouse/bookings/:id/messages` | Warehouse | Pre-login or own-account action (reviewed exception) |
| PATCH | `/warehouse/bookings/:id/accept` | Warehouse | APPROVED account |
| PATCH | `/warehouse/bookings/:id/reject` | Warehouse | APPROVED account |
| PATCH | `/warehouse/bookings/:id/cancel` | Warehouse | APPROVED account |
| PATCH | `/warehouse/bookings/:id/complete` | Warehouse | APPROVED account |
| GET | `/warehouse/receipts/my` | Warehouse | Any logged-in session (read) |
| GET | `/warehouse/receipts/:id` | Warehouse | Any logged-in session (read) |
| POST | `/warehouse/receipts/issue/:bookingId` | Warehouse | APPROVED account |
| POST | `/warehouse/bookings/:bookingId/invoice` | Warehouse | APPROVED account |
| GET | `/warehouse/invoices/my` | Warehouse | Any logged-in session (read) |
| GET | `/warehouse/invoices/operator` | Warehouse | Any logged-in session (read) |
| GET | `/warehouse/invoices/:id` | Warehouse | Any logged-in session (read) |
| PATCH | `/warehouse/invoices/:id/confirm-payment` | Warehouse | APPROVED account |
| POST | `/warehouse/invoices/:id/submit-payment` | Warehouse | APPROVED account |
| POST | `/warehouse/invoices/:id/reject-payment` | Warehouse | APPROVED account |
| GET | `/warehouse/grn/:id` | Warehouse | Any logged-in session (read) |
| POST | `/warehouse/bookings/:bookingId/gate-out-request` | Warehouse | APPROVED account |
| GET | `/warehouse/gate-out/my` | Warehouse | Any logged-in session (read) |
| GET | `/warehouse/gate-out/operator` | Warehouse | Any logged-in session (read) |
| GET | `/warehouse/gate-out/:id` | Warehouse | Any logged-in session (read) |
| PATCH | `/warehouse/gate-out/:id/approve` | Warehouse | APPROVED account |
| PATCH | `/warehouse/gate-out/:id/reject` | Warehouse | APPROVED account |
| POST | `/warehouse/lien/apply` | Warehouse | APPROVED account |
| PATCH | `/warehouse/lien/:id/withdraw` | Warehouse | APPROVED account |
| PATCH | `/warehouse/lien/:id/release` | Warehouse | APPROVED account |
| GET | `/warehouse/insurance/quote/:receiptId` | Warehouse | Any logged-in session (read) |
| POST | `/warehouse/insurance/buy` | Warehouse | APPROVED account |
| GET | `/warehouse/dashboard/operator` | Warehouse | Any logged-in session (read) |
| GET | `/warehouse/admin/all` | Warehouse | Staff: ADMIN |
| GET | `/warehouse/admin/liens` | Warehouse | Staff: ADMIN, MODERATOR |
| PATCH | `/warehouse/admin/liens/:id/confirm` | Warehouse | Staff: ADMIN, MODERATOR |
| PATCH | `/warehouse/admin/liens/:id/reject` | Warehouse | Staff: ADMIN, MODERATOR |
| PATCH | `/warehouse/admin/:id/verify` | Warehouse | Staff: ADMIN |
| PATCH | `/warehouse/admin/:id/active` | Warehouse | Staff: ADMIN |
| GET | `/transport/requests/my` | TransportLifecycle | Any logged-in session (read) |
| GET | `/transport/requests/:id` | TransportLifecycle | Any logged-in session (read) |
| PATCH | `/transport/requests/:id/quote` | TransportLifecycle | APPROVED account |
| PATCH | `/transport/requests/:id/counter` | TransportLifecycle | APPROVED account |
| PATCH | `/transport/requests/:id/accept` | TransportLifecycle | APPROVED account |
| PATCH | `/transport/requests/:id/reject-quote` | TransportLifecycle | APPROVED account |
| PATCH | `/transport/requests/:id/decline` | TransportLifecycle | APPROVED account |
| PATCH | `/transport/requests/:id/cancel` | TransportLifecycle | APPROVED account |
| PATCH | `/transport/requests/:id/tracking` | TransportLifecycle | APPROVED account |
| POST | `/transport/requests/:id/acknowledge` | TransportLifecycle | APPROVED account |
| GET | `/transport/track/:id` | TransportLifecycle | Public / token |
| GET | `/transport/disputes/my` | TransportDisputes | Any logged-in session (read) |
| POST | `/transport/disputes/request/:requestId` | TransportDisputes | APPROVED account |
| GET | `/transport/disputes/:id` | TransportDisputes | Any logged-in session (read) |
| POST | `/transport/disputes/:id/respond` | TransportDisputes | APPROVED account |
| POST | `/transport/disputes/:id/withdraw` | TransportDisputes | APPROVED account |
| GET | `/transport/admin/disputes/` | TransportAdminDisputes | Staff: ADMIN, MODERATOR |
| POST | `/transport/admin/disputes/:id/resolve` | TransportAdminDisputes | Staff: ADMIN |
| GET | `/transport-invoices/my` | TransportInvoices | Any logged-in session (read) |
| GET | `/transport-invoices/issued` | TransportInvoices | Any logged-in session (read) |
| GET | `/transport-invoices/request/:requestId` | TransportInvoices | Any logged-in session (read) |
| POST | `/transport-invoices/request/:requestId` | TransportInvoices | APPROVED account |
| GET | `/transport-invoices/:id` | TransportInvoices | Any logged-in session (read) |
| POST | `/transport-invoices/:id/submit-payment` | TransportInvoices | APPROVED account |
| POST | `/transport-invoices/:id/confirm-payment` | TransportInvoices | APPROVED account |
| POST | `/transport-invoices/:id/reject-payment` | TransportInvoices | APPROVED account |
| POST | `/transport-invoices/:id/void` | TransportInvoices | APPROVED account |
| POST | `/transport-invoices/:id/replace` | TransportInvoices | APPROVED account |
| GET | `/lab-invoices/request/:requestId` | LabInvoices | Any logged-in session (read) |
| POST | `/lab-invoices/request/:requestId` | LabInvoices | APPROVED account |
| GET | `/lab-invoices/:id` | LabInvoices | Any logged-in session (read) |
| POST | `/lab-invoices/:id/submit-payment` | LabInvoices | APPROVED account |
| POST | `/lab-invoices/:id/confirm-payment` | LabInvoices | APPROVED account |
| POST | `/lab-invoices/:id/reject-payment` | LabInvoices | APPROVED account |
| POST | `/lab-invoices/:id/void` | LabInvoices | APPROVED account |
| POST | `/lab-invoices/:id/replace` | LabInvoices | APPROVED account |
| GET | `/payment-proofs/:kind/:invoiceId/` | PaymentProofs | Any logged-in session (read) |
| POST | `/payment-proofs/:kind/:invoiceId/` | PaymentProofs | APPROVED account |
| GET | `/payment-proofs/:kind/:invoiceId/:proofId/url` | PaymentProofs | Any logged-in session (read) |
| DELETE | `/payment-proofs/:kind/:invoiceId/:proofId` | PaymentProofs | APPROVED account |

## Milestone 6A – Quality catalogue and lab test services
| Route | Access |
|---|---|
| `GET /quality/crops`, `GET /quality/crops/:slug/metrics` | Public. Approved/active metrics only. Never carries prices. |
| `GET/PUT/PATCH/DELETE /quality/lab/services…`, `GET /quality/lab/catalogue/:slug` | TESTING_AGENCY, scoped to the caller's own lab. Writes require an APPROVED account. Only place indicative prices are returned. |
| `GET/POST/PATCH /quality/lab/metrics` | TESTING_AGENCY. Proposals start PENDING_REVIEW; a lab can only amend its own unapproved metrics. |
| `/quality/admin/**` | ADMIN only (crops, stages, master metric list, approve / reject / request-changes, seed defaults). |
| `POST /quality/admin/metrics/:id/merge` | ADMIN only (M6B). Folds a pending/changes-requested metric into an approved one of the same type; moves the lab's services, drops duplicates. `approve` also accepts optional `cropIds`. Labs are notified of every decision; admins are notified of every submission or amendment. |

## Milestone 3 – Seller-confirmed test requests
| Route | Access |
|---|---|
| `GET /testing/product-options/:productId` | Any signed-in user. Labs and metrics only, never prices. |
| `POST /testing/requests/for-product`, `POST /testing/requests/:id/cancel` | Approved buyer (not the listing owner). Cancel by the requester while AWAITING_SELLER, REQUESTED, QUOTED, QUOTE_REJECTED or QUOTE_EXPIRED (an open quotation is withdrawn). |
| `GET /testing/seller/requests[/:id]`, `POST …/accept`, `POST …/reject` | Seller roles (FARMER, TRADER, MILLER, EXPORTER), only requests on their own listings (writes need an APPROVED account). Response is an explicit allow-list with no fee/payment/quotation/report fields. |
| `GET /testing/lab/requests/:id/quote-draft`, `POST …/quote`, `POST …/decline` | TESTING_AGENCY, only requests assigned to the caller and already forwarded by the seller (writes need an APPROVED account). Draft pre-fills the lab's own indicative prices. |
| Sample arrangement (`sampleArrangedBy`, `sampleMethod`, `sampleTransporterId`) | Set by the requester when creating a request; shown to the requester, seller and assigned lab. A transporter may only be named when the requester arranges a transport service. It is a preference: nothing is booked and the transporter is not told. |
| Sample transport (`testingRequestId` on a transport request) | Created only by the party who arranges the sample (requester or assigned lab), only when a transport service was chosen and the quotation is approved. One active request per test. The requester and lab see its reference, transporter and progress; the seller sees the transporter and progress; the transporter sees the test number, product and laboratory. Prices, quotes, driver details and disputes stay with the two parties of the transport request. |
| `POST /testing/lab/requests/:id/sample-method` | TESTING_AGENCY, own request, only when the laboratory arranges the sample, before collection and while no transport is booked for it. |
| `/lab-invoices/**` | Requester and issuing laboratory only (staff may read). Issue / confirm / reject / void / replace: the laboratory. Submit payment: the requester. **Never the seller** (404). |
| `/payment-proofs/:kind/:invoiceId/**` | Payer attaches (and removes before submitting); payee sees receipts once the payment is submitted; staff may read. Anyone else gets 404. |
| `POST /testing/requests/:id/quote/approve`, `…/quote/reject` | Requesting buyer only (APPROVED account). Approve sets `fee` to the quoted total and moves the request to ASSIGNED. |
| `GET /testing/requests/:id/quotes` | Requester, quoting lab, admin/moderator. **Never the seller** (404). |
| `POST /testing/requests` (direct, from the Testing page) | Any APPROVED user. Milestone 5: no formula fee (lab quotes), and a listing owned by someone else is refused (use the product-page flow so the seller confirms). |
| `POST /testing/lab/requests/:id/results` | TESTING_AGENCY, own request, only while SAMPLE_COLLECTED / IN_PROGRESS. Report submission for seller-confirmed requests needs a result for every test. |
| `GET /testing/requests/:id/reports`, `GET …/reports/:version/file` | Requester, issuing lab, admin/moderator: every submitted version. **Never the seller** (404); a seller only gets the latest shared results and `…/report-file`. Nothing is returned while the report is a draft. |
| `POST /testing/lab/requests/:id/report/corrections` | TESTING_AGENCY, own COMPLETED request, reason required. Adds a version; submitted versions can never be changed or deleted (database trigger). |
| `POST /testing/requests/:id/share` | Requesting buyer only. Opt-in (default off) to let the seller see results; the seller can then also download the report file (`GET …/report-file`) once COMPLETED. |
| `GET /testing/requests/:id/history` | Requester, listing seller (quotation steps removed, quote statuses collapsed to REQUESTED), assigned lab (only from the point it was forwarded), admin/moderator. |
| Lab endpoints (`requests/my?role=agency`, status, report, upload) | AWAITING_SELLER and SELLER_REJECTED requests are hidden from the lab (404). |
| `GET /orders/:id` | Seller sees testing requests reduced to an allow-list (no fee/payment/report/quotation; quote statuses shown as REQUESTED); buyer unchanged. |


## Milestone 6 – Website CMS
| Route | Access |
|---|---|
| `GET /public/cms/bundle`, `GET /public/cms/pages/:key` | Public, read-only. Published revisions only: no draft, note, author or revision id is ever returned. `Cache-Control: public, max-age=60`. |
| `GET /cms/admin/pages`, `GET /cms/admin/pages/:key`, `GET …/preview`, `GET …/revisions`, `GET …/revisions/:revisionId` | ADMIN only (moderators excluded). |
| `PUT /cms/admin/pages/:key/draft` | ADMIN only. Plain text, registry keys only, per-field length limits, optimistic `baseVersion`. Audited (`CMS_DRAFT_SAVED`). |
| `POST /cms/admin/pages/:key/publish` | ADMIN only. Needs `confirm: true` and the `revisionId` of the current draft. Audited (`CMS_PUBLISHED`). |
| `POST /cms/admin/pages/:key/restore/:revisionId` | ADMIN only. Creates a new draft from an old revision; never publishes. Audited (`CMS_RESTORED`). |
