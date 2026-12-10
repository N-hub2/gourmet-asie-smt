# Stage 2B.1 — Order core review

Status: implemented on `feat/stage-2-orders`, pending technical review and separate owner approval for real database migration, grants and integration writes. No commit or push was made. The `main` branch and `stage-1-approved` baseline remain unchanged at commit `ad2d63962bb95ce2b03b5c9661d0170979310511`. The published main revision was checked before branching.

## Delivered scope

Staff-only backend: open visits, new orders, historical names/prices, actor-scoped idempotency, transactional audit/history, active visit totals, ADMIN status transitions and visit closing. Existing authentication, origin protection and streaming 16 KiB body limit are reused. No mobile ordering UI, dashboard, real menu import, payment, customer QR or POS integration is delivered here.

All active staff can read the restaurant's visits/orders and submit new orders. There is no per-waiter table assignment in the current data model. Only ADMIN can transition, cancel, mark served or close visits. No order-item editing route exists. A cancelled order remains readable but contributes zero to the visit's active total; its historical order total remains available.

## API contract

All routes require a valid active staff session. Mutations require the exact configured Origin and JSON content type. Successful calls currently return HTTP 200, consistent with the existing management API.

| Method and path | Result | Role |
| --- | --- | --- |
| GET /api/catalog | Active category/product/variant names, IDs and prices; up to 1,000 variants | ADMIN, WAITER |
| GET /api/visits | Open visits with table, opening time/actor and active total | ADMIN, WAITER |
| POST /api/tables/:id/visits | Open an active table; reject an existing open visit | ADMIN, WAITER |
| GET /api/visits/:id | Visit details and active total | ADMIN, WAITER |
| GET /api/visits/:id/orders | Non-draft order summaries, limit 1–100, offset 0–100,000 | ADMIN, WAITER |
| POST /api/visits/:id/orders | Submit or replay an order | ADMIN, WAITER |
| GET /api/orders/:id | Order, immutable item snapshots and status history | ADMIN, WAITER |
| POST /api/orders/:id/transitions | Change status with expectedVersion | ADMIN |
| POST /api/visits/:id/close | Close a visit without pending orders | ADMIN |

Open/close accept an empty JSON object (or empty body); unexpected fields are rejected. Invalid IDs, input, keys and quantities return 400; missing authentication 401; forbidden actions/origins 403; unavailable entities 404; business conflicts 409; oversized requests 413. Lock/statement timeout, deadlock and serialization errors return a safe 503. Unexpected failures return a generic French 500 without SQL or credentials.

### Order submission

Send a fresh UUID in the `Idempotency-Key` header for each intentional order. Keep that key for retries after a lost response. Body:

```json
{
  "items": [
    {
      "variantId": "<catalogue-variant-uuid>",
      "quantity": 2,
      "expectedPriceCents": 123
    }
  ]
}
```

The example price is synthetic, not a restaurant menu price. The server reads the actual price and names from locked catalogue rows. `expectedPriceCents` is only the client's confirmation of the displayed price. A mismatch returns 409 with `data.code = PRICE_CHANGED`; fetch the catalogue, display the revised price and obtain explicit confirmation before retrying. Failed transactions do not reserve a key. A successful key cannot be reused with a different price assertion or other content.

Limits: 1–30 distinct variant rows, 1–30 integer units per row, integer price assertion within the existing catalogue API bounds. UUIDs are normalised, duplicate variants are rejected and unknown fields cannot override actor, prices, timestamps or state.

Response: `{ order, replayed }`. Replays return the same order identity with its current state, not a frozen copy of the original HTTP response. They remain valid after visit closure or catalogue changes. Request hashes and internal keys are not returned in order DTOs.

The request hash covers authenticated actor ID, visit ID and explicitly shaped, sorted lines including quantity and expected price. Keys are unique per actor; two different actors using the same key do not share or deduplicate each other's orders. Intentional orders with different keys are allowed even when their items match. Keys are retained with orders; there is no short deduplication window.

## Transactions and concurrency

- Opening locks the restaurant-table row, checks active/open state and inserts the visit plus its audit in one transaction. The existing partial unique index is the final invariant against two open visits.
- Submission takes a transaction-scoped advisory lock derived from actor/key, checks an earlier successful submission, then locks the visit. Catalogue rows are locked FOR SHARE in stable order before validation and snapshots. Hash collisions only cause extra serialisation; a database UNIQUE constraint enforces actor/key uniqueness.
- New orders are assembled as DRAFT and changed to SUBMITTED before the same transaction commits. No intermediate draft is externally committed by this API. Initial status history and audit are in that transaction.
- Transitions and closing lock visit before order, matching submission. Closing rejects any DRAFT, SUBMITTED, PREPARING or READY order. Concurrent transitions require the same expectedVersion; at most one succeeds for that version.
- Each write transaction sets local lock_timeout to 3 seconds and statement_timeout to 10 seconds. The latter applies per statement, not to the whole HTTP request. A failed write rolls back; a submission retry must retain its key. No in-memory mutex or single-process deduplication is relied upon.
- Totals use numeric/BigInt intermediate arithmetic, integer cents and a checked safe-integer JSON result. Submitted, preparing, ready and served orders contribute; draft/cancelled orders do not. Totals are per visit, not accumulated across unrelated visits on the same table. They do not represent payment or settlement.

Allowed ADMIN transitions: SUBMITTED → PREPARING → READY → SERVED; cancellation with a nonblank reason from SUBMITTED, PREPARING or READY. SERVED and CANCELLED are terminal. Every transition records actor/time/history and audit atomically. Version conflicts require refreshing; status transition retries do not have a separate idempotency key in this scope.

Cancellation reasons normalise repeated Unicode whitespace to one space and trim surrounding whitespace. The normalised reason must contain 1–500 Unicode code points and at least one visible character. Entirely invisible/default-ignorable/combining-mark or blank-braille strings are rejected; remaining control characters, including NUL, are rejected. French accents, decomposed accents, non-Latin text and meaningful emoji/joiner sequences are retained. Validation occurs at both API and service boundaries; the same normalised reason is written to history and audit inside the status transaction. This is an API guarantee, not a requirement enforced on arbitrary direct SQL status updates.

## Proposed migration — not applied to the real database

`drizzle/0001_stage2_order_core.sql` and its snapshot/journal append are prepared. The initial migration and snapshot were not changed. There are still twelve application tables.

- orders: nullable client_request_id/request_hash, version with default 1, nullable submitted_at, actor/key UNIQUE and pairing/version checks.
- table_visits: nullable closed_by with a staff foreign key.
- order_status_history: nullable reason.
- order_items: quantity <= 30 CHECK added NOT VALID. It constrains new writes without rejecting or changing pre-existing historical rows. Validation of old rows requires a later explicit decision; no cleanup or automatic rewrite is included.
- Two SECURITY INVOKER trigger functions: order items can only be inserted/updated/deleted while their parent is DRAFT, with at most 30 lines; order identity and submitted timestamps cannot be rewritten and transitions cannot go backwards. DRAFT → SUBMITTED must retain its existing version (the service starts at 1); subsequent transitions must increment version by exactly one. IS DISTINCT FROM guards reject NULL as well as other unexpected values. Finalisation requires 1–30 items and an explicit submitted timestamp. Runtime grants additionally exclude item UPDATE/DELETE.
- Existing records receive no invented submission date, key or cancellation reason. Existing DRAFT fixtures are not converted or removed and can block closing their visit until a separately approved legacy-data policy exists.

Trigger SQL is intentionally maintained in the versioned migration; it is not represented by Drizzle's table snapshot. Use reviewed migrations, not db push, to reproduce these protections.

## Proposed runtime grants — not executed

`scripts/sql/stage2-order-runtime-grants.sql` is a separate review-only script. It runs transactionally as the approved migration role on the approved development database, after the new trigger functions exist. It aborts on unexpected broad privileges rather than revoking or changing unrelated permissions.

New access: SELECT/INSERT on visits, orders, items and history; column-specific UPDATE on visit closing fields and order status/version/submission timestamp/update time; USAGE on order_status; EXECUTE on the two guard functions. Existing catalogue read/update permissions support catalogue locking, and existing INSERT-only audit permission is retained.

No order/visit DELETE, item/history UPDATE/DELETE, runtime DDL, temporary-object privilege, role administration, superuser or migration-journal access is added. No additional staff-profile access is needed because this scope returns actor IDs rather than staff display names. Application ADMIN/WAITER separation remains server-side because both roles share a database connection role.

The final lock-privilege review found no additional grant requirement and did not change the grant script. SELECT FOR UPDATE/SHARE requires SELECT on the referenced columns and UPDATE on at least one column of each locked table. Existing Stage 1 UPDATE rights cover restaurant_tables and the three catalogue tables. The proposed column-level UPDATE rights cover table_visits and orders, including the item trigger's parent-order lock. Item/history UPDATE grants are unnecessary. Actual restricted-role execution on PostgreSQL 17 remains untested.

## Verification

No external PostgreSQL credentials were loaded for testing, no real database was migrated or written, and no grants were executed. Tests use isolated in-memory PGlite or a compiled server without database credentials.

| Check | Final result |
| --- | --- |
| Vitest | 102 passed, 0 failed, 0 skipped across 6 files |
| New Vitest coverage | 28 rule tests + 32 HTTP/PGlite integration tests |
| Existing Vitest regression | 42 tests preserved |
| Playwright compiled-build smoke | 3 passed, 0 failed, 0 skipped; no real DB writes |
| TypeScript | Passed |
| ESLint | Passed |
| Production build | Passed; initial BigInt literal target warning corrected |

HTTP/PGlite coverage includes parallel requests, duplicate key normalisation, actor/visit/payload binding, intentional concurrent orders, stale prices and explicit price reconfirmation, inactive catalogue/table, quantity/line limits, immutable names/prices/items, ADMIN-only lifecycle, cancellation totals/reasons, optimistic version conflicts, submission versus closure, retry after closure, rollback on audit failures, unauthorised access, oversized requests, pagination, migration replay and preservation of a legacy quantity above the new limit. The compiled smoke also verifies all nine new route registrations and the 16 KiB guard.

Additional final-review tests reject unexpected initial versions (including NULL), require exact increments after submission, reject empty/invisible cancellation reasons through HTTP, preserve valid multilingual text and Unicode length boundaries, verify identical normalised reason in history/audit, and roll back cancellation if either history or audit fails. Schema queries verify 14 actual foreign keys on the unchanged initial migration and 15 after the new migration, including the closed_by relationship; the migrated journal contains two records.

PGlite serialises work through an embedded connection. Parallel HTTP tests do not prove multi-connection/process locking, real runtime grant sufficiency or PostgreSQL 17 behaviour under load. Those require a separately approved real-server run. On this feature branch, the existing real PostgreSQL suite now expects two migrations and fifteen foreign keys, checks the added relationship, and fails before writing fixtures if the expected schema is absent. Its initial migration and Stage 1 tag remain unchanged. The real-server suite was not run here.

## Remaining approvals and limits

Next gate: review this migration, trigger policy, API contract and grants; then separately authorise applying them to the development database and adding fresh synthetic records for actual multi-connection PostgreSQL integration tests. No reset or deletion is part of the plan. The updated API must not be activated against the old schema/grants before that gate.

Full mobile ordering, dashboard polling, configurable two-minute alerts, real menu, per-table assignments, settlement, payments, offline submission, POS and deployment are not implemented. Catalogue responses currently have the existing 1,000-entry bound; pagination is needed before exceeding it. No production-readiness or real PostgreSQL integration approval is claimed by these local test results.

## Changed file inventory

- .gitignore
- server/database/schema.ts
- drizzle/meta/_journal.json
- drizzle/0001_stage2_order_core.sql
- drizzle/meta/0001_snapshot.json
- scripts/sql/stage2-order-runtime-grants.sql
- shared/validation/orders.ts
- server/services/order-rules.ts
- server/services/orders.ts
- server/http/order-api.ts
- server/api/catalog.get.ts
- server/api/visits/index.get.ts
- server/api/tables/[id]/visits.post.ts
- server/api/visits/[id]/index.get.ts
- server/api/visits/[id]/orders.get.ts
- server/api/visits/[id]/orders.post.ts
- server/api/visits/[id]/close.post.ts
- server/api/orders/[id]/index.get.ts
- server/api/orders/[id]/transitions.post.ts
- tests/order-rules.test.ts
- tests/order-api.test.ts
- tests/e2e/order-api.spec.ts
- tests/postgres/stage1.spec.ts
- docs/STAGE2B1_ORDER_CORE.md
