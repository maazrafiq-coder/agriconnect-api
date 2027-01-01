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
| PUT | `/settings/admin/eloan` | Settings | Staff: ADMIN |
| PUT | `/settings/admin/einsurance` | Settings | Staff: ADMIN |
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
| GET | `/warehouse/gate-out/auction-awards` | Warehouse | APPROVED account |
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
| GET | `/stock/admin/inconsistencies` | Stock | Staff: ADMIN |
| GET | `/stock/receipts/:id` | Stock | Any logged-in session (read) |
| GET | `/institutions/my` | Institutions | Staff: BANK, INSURANCE |
| POST | `/institutions/my` | Institutions | APPROVED account |
| PUT | `/institutions/my` | Institutions | APPROVED account |
| POST | `/institutions/my/submit` | Institutions | APPROVED account |
| POST | `/institutions/my/documents` | Institutions | APPROVED account |
| DELETE | `/institutions/my/documents/:docId` | Institutions | APPROVED account |
| POST | `/institutions/my/members` | Institutions | APPROVED account |
| PATCH | `/institutions/my/members/:memberId` | Institutions | APPROVED account |
| GET | `/institutions/documents/:docId/url` | Institutions | Staff: BANK, INSURANCE, ADMIN |
| GET | `/institutions/admin/list` | InstitutionsAdmin | APPROVED account |
| GET | `/institutions/admin/:id` | InstitutionsAdmin | APPROVED account |
| POST | `/institutions/admin/:id/decision` | InstitutionsAdmin | APPROVED account |
| PUT | `/institutions/admin/:id/licence` | InstitutionsAdmin | APPROVED account |
| PATCH | `/institutions/admin/documents/:docId` | InstitutionsAdmin | APPROVED account |
| GET | `/loans/products` | Loans | Public / token |
| GET | `/loans/my` | Loans | APPROVED account |
| POST | `/loans/eligibility` | Loans | APPROVED account |
| POST | `/loans/applications` | Loans | APPROVED account |
| GET | `/loans/applications/:id` | Loans | APPROVED account |
| PUT | `/loans/applications/:id` | Loans | APPROVED account |
| POST | `/loans/applications/:id/submit` | Loans | APPROVED account |
| POST | `/loans/applications/:id/withdraw` | Loans | APPROVED account |
| POST | `/loans/applications/:id/respond` | Loans | APPROVED account |
| POST | `/loans/applications/:id/accept` | Loans | APPROVED account |
| POST | `/loans/applications/:id/documents` | Loans | APPROVED account |
| DELETE | `/loans/applications/:id/documents/:docId` | Loans | APPROVED account |
| GET | `/loans/applications/:id/documents/:docId/url` | Loans | APPROVED account |
| GET | `/loans/:id` | Loans | APPROVED account |
| POST | `/loans/:id/confirm-receipt` | Loans | APPROVED account |
| POST | `/loans/:id/payments` | Loans | APPROVED account |
| POST | `/loans/:id/disputes` | Loans | APPROVED account |
| GET | `/loans/:id/statement` | Loans | APPROVED account |
| GET | `/bank/commodities` | Bank | APPROVED account |
| GET | `/bank/products` | Bank | APPROVED account |
| POST | `/bank/products` | Bank | APPROVED account |
| PUT | `/bank/products/:id` | Bank | APPROVED account |
| PATCH | `/bank/products/:id/status` | Bank | APPROVED account |
| GET | `/bank/applications` | Bank | APPROVED account |
| GET | `/bank/applications/:id` | Bank | APPROVED account |
| GET | `/bank/applications/:id/kyc` | Bank | APPROVED account |
| GET | `/bank/applications/:id/kyc/:docId/url` | Bank | APPROVED account |
| POST | `/bank/applications/:id/review` | Bank | APPROVED account |
| POST | `/bank/applications/:id/request-info` | Bank | APPROVED account |
| POST | `/bank/applications/:id/approve` | Bank | APPROVED account |
| POST | `/bank/applications/:id/reject` | Bank | APPROVED account |
| POST | `/bank/applications/:id/documents` | Bank | APPROVED account |
| GET | `/bank/loans` | Bank | APPROVED account |
| GET | `/bank/loans/:id` | Bank | APPROVED account |
| GET | `/bank/loans/:id/draft-schedule` | Bank | APPROVED account |
| POST | `/bank/loans/:id/disbursement` | Bank | APPROVED account |
| POST | `/bank/loans/:id/disbursement/confirm` | Bank | APPROVED account |
| PUT | `/bank/loans/:id/insurance` | Bank | APPROVED account |
| POST | `/bank/loans/:id/cancel` | Bank | APPROVED account |
| POST | `/bank/loans/:id/payments` | Bank | APPROVED account |
| POST | `/bank/loans/:id/payments/:paymentId/verify` | Bank | APPROVED account |
| POST | `/bank/loans/:id/payments/:paymentId/reject` | Bank | APPROVED account |
| POST | `/bank/loans/:id/payments/:paymentId/reverse` | Bank | APPROVED account |
| POST | `/bank/loans/:id/charges` | Bank | APPROVED account |
| POST | `/bank/loans/:id/waivers` | Bank | APPROVED account |
| POST | `/bank/loans/:id/default` | Bank | APPROVED account |
| POST | `/bank/loans/:id/default/clear` | Bank | APPROVED account |
| POST | `/bank/loans/:id/partial-release` | Bank | APPROVED account |
| POST | `/bank/loans/:id/settlement` | Bank | APPROVED account |
| POST | `/bank/loans/:id/settlement/confirm` | Bank | APPROVED account |
| POST | `/bank/loans/:id/disputes` | Bank | APPROVED account |
| GET | `/warehouse-pledges/` | WarehousePledges | APPROVED account |
| PUT | `/warehouse-pledges/receipts/:receiptId/ewr` | WarehousePledges | APPROVED account |
| POST | `/warehouse-pledges/:id/acknowledge` | WarehousePledges | APPROVED account |
| POST | `/warehouse-pledges/:id/releases/:releaseId/acknowledge` | WarehousePledges | APPROVED account |
| POST | `/warehouse-pledges/:id/problem` | WarehousePledges | APPROVED account |
| GET | `/loans-admin/overview` | LoansAdmin | APPROVED account |
| GET | `/loans-admin/applications/:id` | LoansAdmin | APPROVED account |
| POST | `/loans-admin/disputes/:id/resolve` | LoansAdmin | APPROVED account |
| GET | `/loans-admin/warehouses` | LoansAdmin | APPROVED account |
| PUT | `/loans-admin/warehouses/:id/accreditation` | LoansAdmin | APPROVED account |
| GET | `/auctions/admin/` | AuctionsAdmin | APPROVED account |
| GET | `/auctions/admin/config` | AuctionsAdmin | APPROVED account |
| PUT | `/auctions/admin/config` | AuctionsAdmin | APPROVED account |
| PUT | `/auctions/admin/enabled` | AuctionsAdmin | APPROVED account |
| PUT | `/auctions/admin/crops/:cropId/required-metrics` | AuctionsAdmin | APPROVED account |
| GET | `/auctions/admin/cases` | AuctionsAdmin | APPROVED account |
| POST | `/auctions/admin/cases/:id/decide` | AuctionsAdmin | APPROVED account |
| GET | `/auctions/admin/suspensions` | AuctionsAdmin | APPROVED account |
| PUT | `/auctions/admin/suspensions/:userId` | AuctionsAdmin | APPROVED account |
| DELETE | `/auctions/admin/suspensions/:userId` | AuctionsAdmin | APPROVED account |
| POST | `/auctions/admin/awards/:id/void` | AuctionsAdmin | APPROVED account |
| GET | `/auctions/admin/:id` | AuctionsAdmin | APPROVED account |
| POST | `/auctions/admin/:id/review` | AuctionsAdmin | APPROVED account |
| POST | `/auctions/admin/:id/cancel` | AuctionsAdmin | APPROVED account |
| POST | `/auctions/admin/:id/bids/:bidId/void` | AuctionsAdmin | APPROVED account |
| GET | `/auctions/awards/:id` | AuctionAwards | APPROVED account |
| GET | `/auctions/awards/:id/contract` | AuctionAwards | APPROVED account |
| POST | `/auctions/awards/:id/problem` | AuctionAwards | APPROVED account |
| GET | `/auctions/awards/:id/labs` | AuctionAwards | APPROVED account |
| POST | `/auctions/awards/:id/inspection` | AuctionAwards | APPROVED account |
| GET | `/auctions/cases/:id` | QualityCases | APPROVED account |
| POST | `/auctions/cases/:id/lab` | QualityCases | APPROVED account |
| POST | `/auctions/cases/:id/withdraw` | QualityCases | APPROVED account |
| POST | `/auctions/cases/:id/respond` | QualityCases | APPROVED account |
| POST | `/auctions/cases/:id/verification` | QualityCases | APPROVED account |
| POST | `/auctions/cases/:id/adjustment` | QualityCases | APPROVED account |
| POST | `/auctions/cases/:id/evidence` | QualityCases | APPROVED account |
| GET | `/auctions/cases/:id/evidence/:evidenceId/url` | QualityCases | APPROVED account |
| GET | `/insurance/admin/overview` | InsuranceAdmin | APPROVED account |
| GET | `/insurance/admin/config` | InsuranceAdmin | APPROVED account |
| PUT | `/insurance/admin/config` | InsuranceAdmin | APPROVED account |
| GET | `/insurance/admin/policies/:id` | InsuranceAdmin | APPROVED account |
| POST | `/insurance/admin/policies/:id/fee` | InsuranceAdmin | APPROVED account |
| GET | `/insurance/admin/claims/:id` | InsuranceAdmin | APPROVED account |
| POST | `/insurance/admin/complaints/:id/resolve` | InsuranceAdmin | APPROVED account |
| GET | `/insurance/products` | Insurance | Public / token |
| GET | `/insurance/my` | Insurance | APPROVED account |
| GET | `/insurance/subjects/:category` | Insurance | APPROVED account |
| GET | `/insurance/plots` | Insurance | APPROVED account |
| POST | `/insurance/plots` | Insurance | APPROVED account |
| PUT | `/insurance/plots/:id` | Insurance | APPROVED account |
| DELETE | `/insurance/plots/:id` | Insurance | APPROVED account |
| POST | `/insurance/requests` | Insurance | APPROVED account |
| GET | `/insurance/requests/:id` | Insurance | APPROVED account |
| POST | `/insurance/requests/:id/documents` | Insurance | APPROVED account |
| POST | `/insurance/requests/:id/withdraw` | Insurance | APPROVED account |
| POST | `/insurance/quotes/:id/respond` | Insurance | APPROVED account |
| POST | `/insurance/quotes/:id/select` | Insurance | APPROVED account |
| GET | `/insurance/policies/:id` | Insurance | APPROVED account |
| POST | `/insurance/policies/:id/respond` | Insurance | APPROVED account |
| POST | `/insurance/policies/:id/documents` | Insurance | APPROVED account |
| POST | `/insurance/policies/:id/payments` | Insurance | APPROVED account |
| POST | `/insurance/policies/:id/cancel` | Insurance | APPROVED account |
| POST | `/insurance/policies/:id/loan` | Insurance | APPROVED account |
| POST | `/insurance/policies/:id/fee` | Insurance | APPROVED account |
| POST | `/insurance/policies/:id/complaints` | Insurance | APPROVED account |
| POST | `/insurance/policies/:id/claims` | Insurance | APPROVED account |
| GET | `/insurance/claims/:id` | Insurance | APPROVED account |
| POST | `/insurance/claims/:id/documents` | Insurance | APPROVED account |
| POST | `/insurance/claims/:id/respond` | Insurance | APPROVED account |
| POST | `/insurance/claims/:id/withdraw` | Insurance | APPROVED account |
| POST | `/insurance/claims/:id/received` | Insurance | APPROVED account |
| GET | `/insurance/documents/:id/url` | Insurance | APPROVED account |
| GET | `/insurer/overview` | Insurer | APPROVED account |
| GET | `/insurer/products` | Insurer | APPROVED account |
| POST | `/insurer/products` | Insurer | APPROVED account |
| PUT | `/insurer/products/:id` | Insurer | APPROVED account |
| POST | `/insurer/products/:id/status` | Insurer | APPROVED account |
| GET | `/insurer/quotes` | Insurer | APPROVED account |
| GET | `/insurer/quotes/:id` | Insurer | APPROVED account |
| POST | `/insurer/quotes/:id/request-info` | Insurer | APPROVED account |
| POST | `/insurer/quotes/:id/quote` | Insurer | APPROVED account |
| POST | `/insurer/quotes/:id/decline` | Insurer | APPROVED account |
| GET | `/insurer/policies` | Insurer | APPROVED account |
| GET | `/insurer/policies/:id` | Insurer | APPROVED account |
| POST | `/insurer/policies/:id/request-info` | Insurer | APPROVED account |
| POST | `/insurer/policies/:id/accept` | Insurer | APPROVED account |
| POST | `/insurer/policies/:id/reject` | Insurer | APPROVED account |
| POST | `/insurer/policies/:id/payments/:paymentId` | Insurer | APPROVED account |
| POST | `/insurer/policies/:id/issue` | Insurer | APPROVED account |
| POST | `/insurer/policies/:id/cancel` | Insurer | APPROVED account |
| POST | `/insurer/policies/:id/documents` | Insurer | APPROVED account |
| GET | `/insurer/claims` | Insurer | APPROVED account |
| GET | `/insurer/claims/:id` | Insurer | APPROVED account |
| POST | `/insurer/claims/:id/review` | Insurer | APPROVED account |
| POST | `/insurer/claims/:id/request-info` | Insurer | APPROVED account |
| POST | `/insurer/claims/:id/inspection` | Insurer | APPROVED account |
| POST | `/insurer/claims/:id/assessment` | Insurer | APPROVED account |
| POST | `/insurer/claims/:id/decision` | Insurer | APPROVED account |
| POST | `/insurer/claims/:id/reopen` | Insurer | APPROVED account |
| POST | `/insurer/claims/:id/settle` | Insurer | APPROVED account |
| GET | `/insurer/complaints` | Insurer | APPROVED account |
| POST | `/insurer/complaints/:id/reply` | Insurer | APPROVED account |
| GET | `/auctions/deposits/bank` | AuctionDeposits | APPROVED account |
| POST | `/auctions/deposits/:id/verify` | AuctionDeposits | APPROVED account |
| POST | `/auctions/deposits/:id/outcome` | AuctionDeposits | APPROVED account |
| GET | `/auctions/deposits/:id/proof` | AuctionDeposits | APPROVED account |
| GET | `/lot-certificates/mine` | LotCertificates | APPROVED account |
| GET | `/lot-certificates/labs/:cropId` | LotCertificates | APPROVED account |
| POST | `/lot-certificates/tests` | LotCertificates | APPROVED account |
| GET | `/lot-certificates/lab` | LotCertificates | APPROVED account |
| POST | `/lot-certificates/` | LotCertificates | APPROVED account |
| PATCH | `/lot-certificates/:id/status` | LotCertificates | APPROVED account |
| GET | `/lot-certificates/:id/document` | LotCertificates | APPROVED account |
| GET | `/auctions/` | Auctions | Public / token |
| GET | `/auctions/dashboard` | Auctions | APPROVED account |
| GET | `/auctions/form-options` | Auctions | APPROVED account |
| POST | `/auctions/` | Auctions | APPROVED account |
| GET | `/auctions/:id` | Auctions | Any logged-in session (read) |
| GET | `/auctions/:id/bids` | Auctions | Any logged-in session (read) |
| GET | `/auctions/:id/live` | Auctions | Public / token |
| GET | `/auctions/:id/stream` | Auctions | Public / token |
| PUT | `/auctions/:id` | Auctions | APPROVED account |
| POST | `/auctions/:id/submit` | Auctions | APPROVED account |
| POST | `/auctions/:id/cancel` | Auctions | APPROVED account |
| POST | `/auctions/:id/join` | Auctions | APPROVED account |
| POST | `/auctions/:id/bids` | Auctions | APPROVED account |
| GET | `/auctions/:id/offers` | Auctions | APPROVED account |
| POST | `/auctions/:id/award` | Auctions | APPROVED account |
| POST | `/auctions/:id/decline-offers` | Auctions | APPROVED account |
| GET | `/auctions/:id/deposit` | Auctions | APPROVED account |
| POST | `/auctions/:id/deposit` | Auctions | APPROVED account |
| GET | `/rice-scans/admin/overview` | RiceAdmin | APPROVED account |
| GET | `/rice-scans/admin/config` | RiceAdmin | APPROVED account |
| PUT | `/rice-scans/admin/config` | RiceAdmin | APPROVED account |
| GET | `/rice-scans/info` | Rice | Public / token |
| GET | `/rice-scans/my` | Rice | APPROVED account |
| GET | `/rice-scans/link-options` | Rice | APPROVED account |
| GET | `/rice-scans/compare` | Rice | APPROVED account |
| GET | `/rice-scans/for/listing/:id` | Rice | APPROVED account |
| GET | `/rice-scans/for/auction/:id` | Rice | APPROVED account |
| POST | `/rice-scans/` | Rice | APPROVED account |
| DELETE | `/rice-scans/links/:id` | Rice | APPROVED account |
| GET | `/rice-scans/:id` | Rice | APPROVED account |
| GET | `/rice-scans/:id/image` | Rice | APPROVED account |
| DELETE | `/rice-scans/:id/image` | Rice | APPROVED account |
| GET | `/rice-scans/:id/report` | Rice | APPROVED account |
| POST | `/rice-scans/:id/links` | Rice | APPROVED account |
| GET | `/admin/services/summary` | ServicesSummary | APPROVED account |
