# Commercial RA Boost checkout

РАбуста is the separate weekly add-on for the existing РА contour: Viva product
`aa5f492e-17d1-4f02-be28-16dad1660f84`, 8 800 RUB, seven days. It is not the annual
or monthly RA product, and the preview-only ЦУП adapter
`LK_NODE_RED_RA_BOOST_PREVIEW_V1` (#157) is not a publication or purchase
mechanism. This packet adds a private Node-RED tab that can create the exact Viva
transaction and then report payment and activation separately.

## Public request and response

Both routes accept POST with `Content-Type: application/json`, the caller's Viva
bearer token in `Authorization`, and no query parameters. The `/sub_hab` storefront
calls only these routes for РАбуста; it no longer creates the order through the
direct browser Viva transaction endpoint. The two exact nginx locations are
`scripts/nginx/lk-subscription-ra-boost-location.conf`, with separate purchase and
status quotas from `lk-subscription-ra-boost-guard.conf`.

- `/lk/subscriptions/ra-boost/purchase`
- `/lk/subscriptions/ra-boost/status`

Purchase request, with `Idempotency-Key` (8–200 characters of `A-Z a-z 0-9 . _ : -`):

```json
{ "contractVersion": 1, "action": "PURCHASE" }
```

Status request:

```json
{ "contractVersion": 1, "action": "STATUS", "orderId": "<Viva transaction UUID>" }
```

Purchase answers `200` with `AWAITING_PAYMENT`, the original Viva transaction ID,
the original `https://pay.vivacrm.ru` link, 880 000 minor units and `RUB`. A replay
of the same idempotency key, a different key, or a retry after a Node-RED restart
resumes the same open order and never issues a second provider POST. `409` codes
are `RA_BOOST_BASE_SUBSCRIPTION_REQUIRED`, `RA_BOOST_ALREADY_ACTIVE`,
`RA_BOOST_PRODUCT_UNAVAILABLE`, `RA_BOOST_RIGHTS_LOCKED`,
`RA_BOOST_RIGHTS_UNAVAILABLE`, `RA_BOOST_RIGHTS_UNVERIFIED` and
`RA_BOOST_ATTEMPT_CONFLICT`. `202 UNKNOWN` means the provider acknowledgement is
ambiguous and the original attempt must be reconciled; it never returns a payment
link. `503 RA_BOOST_NEW_ORDERS_DISABLED` means existing purchases remain
serviceable but new orders are closed.

Status answers `200` with `PENDING`, `PAID` (payment confirmed, activation still
pending), `ACTIVE` with `activatedAt` and `expiresAt`, `CLOSED`, or `UNKNOWN`
when current provider evidence does not confirm active rights. A missing or foreign
order is `404 RA_BOOST_ORDER_NOT_FOUND`. Status never reports `ACTIVE` from the
journal alone: it re-reads the exact Viva transaction and the linked instance on
every call. A refunded, cancelled or expired entitlement closes the lock; a frozen
instance is reported as `UNKNOWN` with `RA_BOOST_RIGHTS_LOCKED` and keeps the lock.

## Purchase lock

`lk_ra_boost_checkout_ops` stores exactly one document per
tenant + client + product. Its `_id` does not contain the idempotency key, so the
lock is atomic across equal and different keys, concurrent requests and process
restarts. The lock states are:

| State | Meaning |
| --- | --- |
| `DISPATCHING` | claimed; a single Viva create may be in flight |
| `UNRESOLVED` | provider acknowledgement lost; reconcile before any retry |
| `HELD` | one exact unpaid order exists; the payment link may be resumed |
| `PAID` | payment confirmed; activation may still be pending |
| `ACTIVE` | provider payment and linked instance were verified |
| `CLOSED` | terminal: refund, cancellation, expiry or provider closure |

`DISPATCHING`, `UNRESOLVED`, `HELD`, `PAID` and `ACTIVE` all block a new order.
Only a terminal `CLOSED` lock (or no lock) allows a new attempt, and only when the
new-order flag is enabled. A `CLOSED` replay of the original key returns `CLOSED`.

The route claims the row with `insertOne`; a duplicate-key error is caught and
routed back to re-read the winner instead of failing or retrying the POST. The
single Viva `POST /transactions` is authorized only by a successful insert or a
compare-and-set claim of a `CLOSED` row. A lost, early or late response is settled
by compare-and-set on the state that was read; a late create response can never
overwrite a row already reconciled to `HELD`/`PAID`/`ACTIVE`.

## Viva validation and reconciliation

The create response must contain exactly one transaction UUID, the exact 880 000
minor-unit `toPay` and a `https://pay.vivacrm.ru` link. Before a link is returned,
the route reads the exact transaction with the service token and verifies owner,
single `SUBSCRIPTION` line, product, count, amount, zero discount, currency and the
absence of refunds. Any mismatch leaves the attempt `UNRESOLVED` and exposes no
link.

Reconciliation lists the actor's provider transactions page by page (bounded at
five pages), requires complete page metadata, and accepts only exact owner,
product, amount, `UNPAID`/`PAID` rows created inside the attempt window. Historical
orders outside the window, foreign clients and ambiguous multiple matches are
rejected. The chosen order is read back and validated before the state changes.
A late `PAID` order moves the lock to `PAID` and follows the normal activation
check; it never returns a checkout link.

## Activation and limits

`ACTIVE` requires the exact transaction `PAID`, a Viva instance linked to that
same transaction and actor, `ACTIVE`, not frozen, activated at or after payment and
still valid. The route never writes `lk_subscription_daily_booking_ops`; limits are
not reset, granted or extended by the purchase. Only
`lk_ra_boost_checkout_ops` is written.

## Flags and recomposition

- `LK1_RA_BOOST_CHECKOUT_ENABLED` — services the two routes; default off.
- `LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED` — authorizes new orders; default off.
  With it off, `HELD`/`PAID`/`ACTIVE`/`CLOSED` attempts and status stay
  serviceable, while a new purchase answers `503 RA_BOOST_NEW_ORDERS_DISABLED`.
- `LK1_RA_BOOST_CHECKOUT_TERMS` — the approved published snapshot JSON.
- `LK1_RA_BOOST_CHECKOUT_RETURN_URL` — `https://padlhub.ru/lk-test` or
  `https://padlhub.ru/lk`.
- `vivacrm_access_token` / `vivacrm_token_expires_at` — existing service credential
  for readback and instance scans only.

The checked-in terms snapshot requires `publicationDigest` to equal
`sha256:<canonical policy without the digest>`; the contract rejects a mismatch. The
snapshot is built by `scripts/ra_boost/build_terms.mjs` from the exact Viva card and
an approved station/service scope file.

`composeRaBoostCheckout` appends one private tab to a fresh exact preimage using the
existing `lk_subscription_booking_find_20260804` Mongo anchor: two POST routes,
their CORS preflight, admission, router, HTTP transport, find/update/insert nodes on
`lk_ra_boost_checkout_ops`, catch-to-router duplicate recovery and two response
nodes. Existing nodes, routes and collections are preserved; overlapping routes, a
missing anchor or a changed preimage are rejected. No index or collection migration,
workflow dispatch, deployment or real payment is included.

The route is not a booking grant. Booking an event with the purchased Boost still
requires the ordinary subscription booking route and a separate approved
entitlement decision for the add-on. This packet confirms the purchase write and its
payment/activation evidence, not a live provider payment or a production
deployment.

## Local evidence

`RA_BOOST_MONGO_URI=mongodb://127.0.0.1:27018/ra_boost_checkout_test npm run
test:ra-boost-checkout` runs the pure admission/router/response matrix plus real
MongoDB concurrency, restart, PAID-delay, sale-disable, stale-`ACTIVE`, frozen,
refund/cancel, reconciliation pagination/window/`PAID` and late-response cases.
Without `RA_BOOST_MONGO_URI` the real-database case is skipped. The pure checkout
tests and `test:ra-boost-terms` are part of `test:subscription-critical-matrix`,
which the LK1 exact-head gate executes. `scripts/validate_ra_boost_terms.mjs`
validates a published snapshot against the exact product, amount, term, tenant,
scopes and digest. Results are LOCAL; provider, staging and production evidence
remain separate.
