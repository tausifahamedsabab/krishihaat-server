# KrishiHaat — Architecture & Business Decisions

## Five application collections

Exactly five application collections exist: `users`, `crops`, `batches`,
`orders`, `payments`. Better Auth's internal `session`, `account`,
`verification` and `jwks` collections are authentication infrastructure in
the same database and are not application collections. No duplicate user
identity collection is ever created: Better Auth owns `users`
(`user.modelName: "users"`) and Mongoose maps onto that same collection.

## Shared Better Auth + Mongoose identity

Better Auth writes users through the official MongoDB driver adapter
(separate `MongoClient`, `mongodbAdapter(db, { client })` for Atlas
transactions — never Mongoose's client, whose ObjectId class differs).
By default the adapter stores `_id` and reference fields as BSON ObjectId
and surfaces hex strings to the API; no custom/UUID id generator is set, so
Mongoose `ObjectId` references (`ref: "User"`) resolve correctly.
Mongoose declares no unique email index (the adapter owns `user_email_uidx`).

## JWT verification

Better Auth sessions (httpOnly cookie) mint 15-minute EdDSA JWTs via the
JWT plugin (minimal payload: `id`, `email`; subject = user id). Express
verifies independently with `jose` against the remote JWKS endpoint,
pinning issuer/audience (`BETTER_AUTH_URL`) and algorithm, then loads the
**current** user from MongoDB by `sub`. Role/verification changes therefore
apply immediately; token claims are never trusted for authorization.
Re-minting happens silently while the session cookie is valid — there is
no refresh-token grant.

## Operator verification

Registration always creates `role: "user"`, `isVerified: false`
(`input: false` additional fields — signup, profile update and OAuth
profile mapping cannot set them). An admin approves via
`PATCH /api/users/admin/:id/verify-operator`, which atomically sets
`role: "operator"` + `isVerified: true` (rejection stores an optional
reason). Only verified operators pass `verifyOperator`. The first admin is
created only by the trusted local bootstrap script — there is no public
promotion endpoint, and the role endpoint refuses to grant `admin` or to
modify existing admins.

## Pending-order lifecycle & atomic stock decrement

Creating an order validates batch Open/not-expired/whole-kg/min/available
and calculates amounts server-side, then stores `pending_payment`.
**No stock is reserved or decremented at this point** — several pending
orders may exceed availability by design. Stock moves exactly once, only
after server-to-server SSLCommerz validation (`VALID`/`VALIDATED` with
matching `tran_id`, amount and currency against the stored payment):
the payment is claimed `initiated → validated` with a conditional update
(duplicates lose), then one conditional atomic update
`{ _id, status: "Open", availableKg: { $gte: qty } }` with `$inc` either
decrements and marks the order `paid`, or matches nothing.

## Payment idempotency & refund_pending

Duplicate success/IPN callbacks are safe: finalized payments short-circuit,
and a `validated` payment whose fulfilment was interrupted resumes only at
the atomic stock step, which itself cannot decrement twice. If validation
succeeds but stock is insufficient/closed, the valid payment record is
preserved and transitions `validated → refund_pending`; the order becomes
`cancelled` (pending orders of a cancelled batch are likewise cancelled;
its paid orders move to `refund_pending` with their payments). Automatic
gateway refunds are **not** executed by this codebase — `refund_pending`
is the durable queue state for manual/sandbox-external refund handling.
Failed validation marks the payment `failed` and never touches stock;
browser redirects are never treated as proof of payment.

## Server-side amounts

Prices, delivery charges and totals always come from the batch/order
records at order time (snapshotted). Client-supplied amounts, buyer ids
and operator ids are ignored for computation and authorization.

## Pagination, filtering & aggregation

List endpoints paginate server-side with `{ data, pagination }` envelopes
and allow-listed filters/sorts (regex searches are escaped). Dashboard and
overview numbers come from MongoDB aggregations (`$group`/`$cond`/
`$dateTrunc`), never from client-side partial lists. Revenue = sum of
`validated` payment amounts (paid-order totals mirror this).

## Notifications are derived, not stored

Notifications are computed on read from the five application collections —
there is intentionally **no `notifications` collection** (the assignment
allows exactly five). `GET /api/notifications/my` derives events from
orders, payments, batches and pending operator applications scoped by the
verified JWT identity and database role, with stable ids
(`<type>:<sourceId>`), newest-first ordering and bounded candidate queries
(existing user/batch indexes). Read state is a single server-owned
`notificationsLastReadAt` timestamp on the existing `users` document,
only ever written by `POST /api/notifications/read` from the verified
token identity — never via profile updates or Better Auth fields.
Limitations: only events reliably reconstructable from current records
are emitted (e.g. payment `initiated` is not an outcome, and operator
approval/rejection *history* cannot be dated reliably since no timestamp
is stored for it, so only currently-pending applications surface);
counts cover the latest bounded candidate window per source.

## Batch state machine

`Open → Dispatched → Delivered`; `Open → Cancelled` (admin may also cancel
a dispatched batch through the same transition service). Transitions are
compare-and-swap updates on the current status; editing is Open-only and
`totalKg` may not drop below sold quantity. Crops referenced by batches
cannot be deleted — only deactivated.

## Batch listing availability

`listingType` is `ready` (harvested/prepared: harvest date today or in the
past) or `upcoming` (future harvest, preorderable: harvest date strictly in
the future). Date checks use UTC calendar days, never browser-local time.
Documents created before the field existed are interpreted as `upcoming`
at serialization time; they are not rewritten in the database. Operators may
reclassify an Open batch in either direction through the normal edit flow,
subject to the same date rules. `listingType` no longer decides whether a
buyer can order: it is retained for compatibility only (see below).

## Preorder queue and stock allocation

Order type is decided by the server from the persisted stock state only
(never by client input): a batch with `availableKg > 0` sells a Normal
Order; a stocked-out batch queues a Preorder. `listingType` and the harvest
date no longer gate ordering. Open and Dispatched batches accept new
orders; Delivered and Cancelled are terminal for new orders.

Preorder lifecycle is stored on the order in `preorderState`:
`queued -> allocated -> fulfilled`, or `allocated -> expired`.
`allocatedAt` / `allocationExpiresAt` record the allocation and its 24h
payment window. Legacy orders have no `preorderState` and keep their
original immediate-payment behavior; orders without `orderType` are
preorders.

Stock arrives through `POST /api/batches/:id/stock-arrivals` (the batch's
operator or an admin). It atomically `$inc`s both `totalKg` and
`availableKg`, then runs the allocation pass for that batch: expired
allocations are released first (stock returned, order cancelled), then
queued preorders are served strictly FIFO, full quantity only. If the
oldest order cannot be fully covered, nothing younger is allocated.
Allocation reserves stock by decrementing `availableKg`, so a reserved
quantity is never offered to normal orders; paying an allocated preorder
finalizes the order without a second decrement.

Concurrency: the deployment has no MongoDB transactions, so every step is
a single-document atomic compare-and-swap. Allocation reserves stock first
and then claims the order, returning the reservation if the claim is lost;
release claims the order first and then returns the stock. A crash between
the two writes can only leave stock reserved (conservative), never
oversold, negative or double-allocated.

Expiry processing runs through a Vercel Schedule (cron expression
`*/15 * * * *` on the Hobby plan) hitting
`GET /api/cron/preorder-expiry`, protected by `CRON_SECRET` (the endpoint
returns 503 without a configured secret and 401 without the Bearer token),
and also whenever an allocation is triggered (stock arrival, expired
payment attempt). The schedule is only a trigger: all state lives in
MongoDB, so a restart or a missed tick re-sweeps every overdue allocation
on the next run, and the compare-and-swap claims make concurrent sweeps
from multiple server instances release each allocation exactly once.
Sweep errors are logged by error name only and never stop the server.
Increasing `totalKg` through the legacy batch edit runs the same
allocation pass (never on unchanged or decreased quantities), and quantity
edits are guarded by a compare-and-swap on the previously read
`totalKg`/`availableKg` so concurrent sales or reservations are never
overwritten.
