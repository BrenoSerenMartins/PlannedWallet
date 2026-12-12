# Routes

The pilot implements the routes below, published in `api/openapi.json`. Generated frontend transport types live in `app/src/shared/api/generated.d.ts`. Transaction details currently open in a dialog from the history screen, rather than a separate frontend detail URL.

## Frontend
| Route | Feature |
| --- | --- |
| `/sign-in`, `/sign-up` | Authentication |
| `/auth/callback`, `/forgot-password`, `/reset-password` | Verification and account recovery |
| `/workspaces` | Workspace directory, creation and seven-day trash |
| `/` | Home/dashboard |
| `/accounts`, `/accounts/:accountId` | Account directory, scoped transactions, linked pockets and linked cards |
| `/planning`, `/planning?view=commitments` | Monthly budgets, actual comparison, saved prior-month copy, commitments and forecast |
| `/transactions` | Filtered history and transaction detail |
| `/imports`, `/imports/:importId` | Automatic mixed-bank/month batch queue, individual upload, review, confirmation and history |
| `/cards` | Cards, purchases, bills and payments |
| `/wealth` | Investments, assets/debts and position history |
| `/categories` | Groups and categories |
| `/counterparties` | People and businesses, confirmed aliases, category rules and linked credit cards |
| `/recognition` | Assisted review with per-movement category changes and a batch preview |
| `/settings?view=appearance`, `/settings?view=data`, `/settings?view=account` | Theme, device notifications, export/restore and account settings |
| `/settings/categories` | Compatibility redirect to categories |

Authenticated routes handle session loading and expiration explicitly; client routing is not an authorization boundary.

Guided tours render the normal app routes in a separate same-origin document, with an in-memory router, query cache and API transport. The coach highlights the actual controls on desktop and mobile. The demo sends a generated sample statement and keeps all financial changes in memory. Settings → Account reopens the full tour, and the Planning menu reopens its focused tour. Completion and dismissal are recorded per user and tour ID through `/tours`. An owner can also name a new space and choose its encryption setting during onboarding. The mobile browser install prompt has its own dismissal interval.

The mobile dock exposes Home, Planning, Cards, Transactions and Import, followed by More. The header gear opens Settings on mobile and desktop. Import is also a primary desktop destination.

## REST
| Endpoint | Owner and intent |
| --- | --- |
| `GET /health`, `GET /ready` | Process liveness and database readiness |
| `GET/POST /v1/workspaces` | Workspaces: list owned spaces/provision default and create a private space |
| `GET /v1/me` | Profiles: authenticated user context |
| `GET/POST /v1/accounts` | Accounts: list/create owned accounts |
| `GET/PATCH /v1/accounts/:id` | Accounts: detail/update metadata or reviewed opening position |
| `GET/POST /v1/categories`, `PATCH /v1/categories/:id` | Categories: list/create/update; category type is immutable |
| `GET/POST /v1/transactions` | Ledger: filtered list/manual entry |
| `GET/PATCH /v1/transactions/:id` | Ledger: detail/version-checked correction |
| `POST /v1/transactions/:id/reversals` | Ledger: explicit reversal with impact checks |
| `PATCH /v1/cards/:id/bills/:month/total` | Cards: version-checked manual bill total. Confirmed imported cycles reject manual edits |
| `POST /v1/transfers` | Ledger: atomic pair of opposing account movements |
| `GET/PUT /v1/planning/:month` | Planning: month summary and complete version-checked budget replacement |
| `POST /v1/planning/:month/copies` | Planning: copy preceding month targets with expected source/target versions |
| `POST /v1/imports/:id/history` | Imports: retain normalized rows solely for consultation, without ledger writes |
| `POST /v1/imports/:id/reviews` | Imports: reopen retained history for explicit financial review |
| `GET/POST /v1/imports` | Imports: history/upload (PDF, CSV, XLSX account statements) and persisted review draft |
| `GET /v1/imports/:id` | Imports: review state, source/recorded opening positions, mismatch flag and receipt if confirmed |
| `PATCH /v1/imports/:id/items/:itemId` | Imports: reviewed corrections/selection with draft version check |
| `POST /v1/imports/:id/classifications` | Imports: user-invoked bulk classification proposal, preserving reserved-money transfers |
| `POST /v1/imports/:id/confirmations` | Imports: atomic, idempotent confirmation of the reviewed version |
| `POST /v1/imports/:id/reversals` | Imports: safe reversal of batch-owned movements |
| `GET /v1/dashboard?from=...&to=...` | Dashboard: period summary and coverage-aware balances |
| `GET /v1/exports?format=json\|csv` | Data export: versioned full backup or transaction analysis |
| `POST /v1/restores`, `GET /v1/restores/:id` | Data export: validate backup and preview restore impact |
| `POST /v1/restores/:id/confirmations` | Data export: reviewed atomic restore with retry protection |
| `GET /docs`, `GET /openapi.json` | OpenAPI, controlled by deployment configuration |

## Contract rules
- Financial endpoints require `X-Workspace-Id`; the server verifies ownership before entering the scoped transaction. Workspace listing/creation uses user scope only. Missing selection returns 400; another owner’s space returns 404.
- All business endpoints require verified user identity. Derive ownership server-side, never from a supplied `userId`.
- Lists return a consistent collection with continuation metadata. Errors use a safe Problem Details shape with stable machine-readable codes, field errors when appropriate, and a request ID.
- Require reviewed versions for import/restore confirmation and `If-Match` for financial edits. Persist idempotency keys/receipts for confirmations and atomic transfer creation; reject reuse with different input.
- Use 401 for absent/invalid identity, non-enumerating 404 for inaccessible owned resources, 409 for state/idempotency conflicts, 412 for stale versions, 413 for oversized uploads, and 422 for recognized but invalid financial input. DTO syntax errors use 400.
- Multipart upload and export endpoints are authenticated and never cached as public data. Limits, pagination, and date semantics are documented in generated OpenAPI.

Planning month keys are YYYY-MM, from 1900-01 through 9998-12. Save/copy bodies carry edit versions; copied targets do not copy transactions or overwrite target notes. GET import previews expose statement start/account opening dates, sourceFormat and a date mismatch flag. Historical rows remain separate from `/transactions` and financial summaries until explicit confirmation. These new fields/endpoints preserve the existing health and financial movement contracts.

Settlement CSV uses the same import endpoints. Previews add reportType, canIntegrate and nullable balances; items add typed nullable payment metadata. Settlement reports support draft/history consultation only: classification/item edits, confirmation and reviews for integration return conflicts. Account-statement workflows are preserved.

## Category hierarchy and review UX
- GET/POST /v1/category-groups and PATCH /v1/category-groups/:id operate in the Categories module with existing verified workspace scope. Group type is immutable.
- Categories accept optional nullable groupId (omitting it on update preserves the existing group) and return groupId/groupName. Planning lines include the same presentation metadata. Existing category IDs remain stable.
- Import items add derived duplicateLocked/duplicateReason. Attempts to edit proven duplicates return 409; confirmation automatically skips newly detected copies and returns skippedDuplicates.
- Financial JSON backup exports version 4 with categoryGroups and portable source evidence; restores accept v1/v2/v3/v4.
- Frontend /categories is the dedicated hierarchy screen; /settings/categories redirects there. Existing account/transaction/import routes remain. Preferences and imports have section switchers; mobile More opens a navigation dialog.

Default groups add isDefault to group resources. GET /v1/category-groups/:id/deletion-preview returns the category count, default destination and conflicting names. DELETE /v1/category-groups/:id atomically moves categories and returns deleted/movedCategories/destinationGroupId; inaccessible groups return 404 and default/conflicting deletions return 409. Existing nullable groupId input now resolves to the real matching default. Deletion always rechecks ownership and conflicts, independent of the preview.

Account resources add canEditOpeningPosition. Import previews add canAdjustOpeningPosition, openingDifference and up to five same-account previousImports with IDs, date ranges and draft/history status. Existing draft previews show automatic cash-flow defaults; confirmed receipts persist those types. Confirmation errors distinguish an editable first opening position from a prior-period reconciliation gap. No endpoint or schema is removed.

POST /v1/imports/:id/reprocess accepts version and optional resetClassification. POST /v1/imports/:id/reprocess-file accepts multipart file/version/resetClassification with existing 10 MB and bounded worker limits. Both return the refreshed preview and require owned workspace scope; confirmed/reversed batches return 409, stale versions 412 and wrong original hashes 422. Preview adds canReprocess. Neither endpoint confirms financial entries.

DELETE /v1/categories/:id archives the owned category and returns id/archived. Repeat requests are idempotent; cross-owner/workspace IDs return 404. Archived categories disappear from active category choices and fail new-entry validation, while existing ledger/planning records retain their references.

Planning totals add nullable incomeDifference, expenseDifference and resultDifference (income/result actual-minus-plan; expense plan-minus-actual). Virtual unassigned planning rows are labeled Outros with categoryId/groupId null and remain included in actual totals. No new category records or schema changes.

Settlement evidence reads (first enrichment slice): GET `/v1/imports/:id/matches` previews exact/ambiguous/unmatched/unsupported source correspondence; GET `/v1/imports/transaction-sources/:transactionId` returns retained matching details for an owned active movement. Both are scoped read-only operations. `/transactions?transaction=<uuid>` opens the transaction dialog, including complementary Mercado Pago details when present. The existing POST /v1/imports/:id/confirmations now supports settlement/EDI creation and reconciliation; history can reopen through the existing reviews endpoint.

Transaction GET/list resources expose reconciliationStatus (pending/reconciled); list accepts reconciliation=pending|reconciled. Import previews expose action, reason, compatible link candidates and existing transaction linkage; review accepts linkedTransactionId or explicit confirmNew. Both external source IDs and portable source-event facts are retained.

Alelo uploads use the existing POST /v1/imports and reviewed lifecycle; account institution is checked before extraction. Import previews add institution and reconciliationCapability (running_balance|partial); benefit_statement is a supported report type. Account types add benefit_food/benefit_meal. Dashboard adds benefitBalance/reserveBalance/recordedResources; balance now means recorded available cash excluding benefits/reserves. GET /v1/planning/:month accepts scope=all|cash|benefits (default all) for actuals only. POST /v1/accounts/:id/balance-adjustments records an idempotent reviewed manual current-balance correction with expectedBalance/targetBalance/reason.

Import previews add willInitializeOpening for empty-account automatic date/balance setup and refundCandidates/refundOfId for explicit return origins. Existing item PATCH accepts refundOfId; confirmation creates a linked refund or reclassifies a matched cash entry without reposting it. Transaction resources/JSON v4 include optional refundOfId. Historical opening differences are warnings rather than financial-confirmation blocks; pre-opening dates on established accounts remain guarded.

## Counterparty automation
Frontend `/counterparties` manages agents, source identifiers and category rules. REST `/v1/counterparties` lists/creates agents; PATCH `/:id` renames/enables/disables; POST `/:id/relations` saves a scoped relation and applies recognized history; PATCH `/rules/:id` configures/enables/disables a rule with If-Match; DELETE `/:agent/identifiers/:id` disables recognition. Transaction writes and import review accept explicit counterparty/remember choices; read resources expose rule provenance.

2026-10-27 policy: uploads reject EDI with an account-statement instruction. Public import confirmation and both reprocess routes reject retained EDI batches; reads and reversal remain. Account create/update opening fields are optional/deprecated for legacy compatibility.

Identity recognition adds POST /v1/counterparties/suggestions (scoped read-only lookup with accountId/sourceKind/value) and POST /v1/counterparties/:id/identifiers (explicit alias acceptance with linked/categorized counts, no category required). Transaction/import review inputs add optional rememberCounterparty. Import previews add advisory counterpartySuggestions. The /counterparties frontend label becomes Pessoas e estabelecimentos; existing paths remain compatible.

2026-10-30 balance basis: POST /v1/accounts/:id/balance-adjustments retains its path/idempotency header but returns a balance-history event, not a transaction; expectedVersion is additive. GET /v1/accounts/:id/balance-history returns recent records plus the active origin. POST /v1/accounts/:id/balance-adjustments/:eventId/reversals uses If-Match on account version. POST /v1/accounts/:id/balance-basis/imports/:importId considers a complete confirmed source. Account/import resources expose optional balanceBasis; JSON backup format advances to v6 with older versions accepted.

Overview revision (2026-10-30): `GET /v1/dashboard?from=...&to=...` adds `expenseGroups` (`groupId|null`, `name`, signed net `amount`, `count`). Existing totals and balance semantics are unchanged. Browser `/?month=YYYY-MM` and `/planning?month=YYYY-MM` retain period selection in history. Overview transaction links carry inclusive `from`/`to` plus optional `type`; the transaction list converts the displayed inclusive end to the API's exclusive end. Malformed date/month query values are ignored. No new write endpoint or migration.

Monthly comparisons/lifecycle: `GET /v1/dashboard/history?month=YYYY-MM&months=2|4|7|12` returns chronological zero-filled months with signed income/expense, typed count and unclassified count. Ranges end at the selected month, from 1900 through 9998. Dashboard summary also adds `expenseCategories`. `GET /v1/workspaces/trash` lists restorable owned spaces with deletedAt/deleteAfter; `DELETE /v1/workspaces/:id` starts retention without extending retries; `POST /v1/workspaces/:id/restorations` restores the same space before expiry. These workspace routes use verified owner scope without an active selection. Normal financial routes reject deleted spaces. No public hard-delete or purge endpoint exists.

MP reference refinement (2026-10-31): account/import basis resources add optional referencePoint=closing and referenceKey. `POST /v1/accounts/:accountId/balance-reference` reselects confirmed MP evidence with the displayed If-Match account version. Existing `POST .../balance-basis/imports/:id` validates the supplied source then reselects the newest eligible account reference. `GET /v1/accounts` and `GET /v1/dashboard` can upgrade eligible legacy MP projections under owner/workspace/account locks; period-history reads remain read-only. Confirmation receipts add balanceBefore/balanceAfter/referenceStatus and generated counts. `POST /v1/imports/:id/items/reviews` accepts version, 1–100 unique explicit itemIds, and selection/category action; draft/type/duplicate/link/refund boundaries are checked server-side and the updates are atomic. No public DTO exposes deferred balance-refresh workflow control.

## Automatic invoice routing and source replacement
`GET /v1/cards/invoice-destinations?institution=...` returns scoped active card hints from issuer names and confirmed encrypted source metadata. `POST /v1/imports/detect` additionally returns source months/period, invoice due-month provenance and totals for the batch queue. `POST /v1/cards/invoices/:importId/confirm` optionally accepts `X-Replaces-Invoice` to authorize replacement of the exact confirmed source shown in the preview; stale source/version intents are rejected. Existing per-file confirmation and ownership checks remain authoritative.


A linked pocket is a reserve account attached to a checking or savings account. Its movements share the ledger and reserve totals. The account detail exposes child pockets, their history and a dated balance reference, as well as the cards that use it for payments. The linked-cards tab shows current invoice totals, outstanding amounts and available limits. New cards created here use this account for payments and appear in the same tab. An explicit link opens the full card view. Metas was retired. Old backup files can still restore other finance data.
