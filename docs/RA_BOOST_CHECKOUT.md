# Commercial RA Boost checkout

РАбуста is the separate weekly add-on for the existing РА subscription contour:
Viva product `aa5f492e-17d1-4f02-be28-16dad1660f84`, 8 800 RUB, seven days.
It is not the annual or monthly RA product, and the preview-only ЦУП adapter
`LK_NODE_RED_RA_BOOST_PREVIEW_V1` (#157) is not a publication or purchase
mechanism. This packet adds a private Node-RED tab that can create the exact Viva
transaction and then report payment and activation separately.

## Public request and response

Both routes accept POST with `Content-Type: application/json`, the caller's Viva
bearer token in `Authorization`, and no query parameters.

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
of the same idempotency key returns the same order without a second provider POST.
`409` codes are `RA_BOOST_BASE_SUBSCRIPTION_REQUIRED`, `RA_BOOST_ALREADY_ACTIVE`,
`RA_BOOST_PRODUCT_UNAVAILABLE` and `RA_BOOST_ATTEMPT_CONFLICT`. `202 UNKNOWN` means the provider acknowledgement is
ambiguous and the original attempt must be reconciled; it never returns a payment
link. `503` means the route, terms or service credentials are unavailable.

Status answers `200` with `PENDING`, `PAID` (payment confirmed, activation still
pending), `ACTIVE` with `activatedAt` and `expiresAt`, `CLOSED`, or `UNKNOWN`
when the provider evidence does not match. A missing or foreign journal entry is
`404 RA_BOOST_ORDER_NOT_FOUND`. Activation is reported only after the exact
transaction is `PAID` and a Viva instance linked to that same transaction is
`ACTIVE`, unfrozen, activated at or after the payment time and still valid.

## Purchase rules

The route reads its approved snapshot from `LK1_RA_BOOST_CHECKOUT_TERMS`. The
snapshot must be `PUBLISHED`, current and bound to tenant `iSkq6G`, the exact
product, 880 000 minor units and seven days. The Viva product card read with the
caller's token must still be named `РАбуста`, cost the same amount, last seven
days, have no monthly/annual alias, be externally sellable and carry the same
provider restrictions as the snapshot.

A purchase requires an `ACTIVE` Viva instance of one of the snapshot's
`baseProducts` plans for the same actor. The purchase is refused while any
`ACTIVE` Boost instance is still valid: repeat purchase becomes possible only
after the current Boost expires and is never summed with it. Creating the order
does not touch `lk_subscription_daily_booking_ops`; limits are not reset,
granted or extended by the purchase. Only the private
`lk_ra_boost_checkout_ops` collection is written.

Return URLs, price, product, tenant and actor phone are server-owned. The browser
cannot supply them. The route uses only the exact `/end-user/api/v1/iSkq6G`
profile, product, subscription and transaction paths, plus the existing
service-token readback of the transaction and instances. Redirects are not
followed and every provider response must echo the exact expected URL.

## Dispatch and recovery

The purchase claims its idempotency key in MongoDB with majority write concern
before the single Viva `POST /transactions`. Only the insert ACK authorizes that
POST. A provider failure, a lost acknowledgement or a response that does not
contain one UUID transaction, `toPay` 880 000 and a `pay.vivacrm.ru` link leaves
the attempt `UNRESOLVED`; no payment link is returned. Repeating the same
idempotency key reconciles through the actor's transaction list and adopts only
one exact unpaid Boost order created for that attempt. A different key resumes the
same open order instead of authorizing a second charge. The journal stores no bearer token, and a completed
activation or closure removes the checkout URL. Payment and activation transitions
are compare-and-set on the previous phase and record the payment time, activation
window and an evidence digest.

## Source composition and activation

`composeRaBoostCheckout` builds a reviewed exact-graph candidate from a fresh
live preimage and the existing `lk_subscription_booking_find_20260804` Mongo
anchor. It appends one private tab with the two POST routes, their CORS preflight
handlers, a single HTTP transport, find/update nodes on
`lk_ra_boost_checkout_ops`, a catch node and separate response nodes. Existing
nodes, routes and collections are preserved; overlapping routes, a missing anchor
or a changed preimage are rejected. No collection/index migration, workflow
dispatch, deployment or real payment is included.

Runtime flags and configuration:

- `LK1_RA_BOOST_CHECKOUT_ENABLED` — enables this tab; default off.
- `LK1_RA_BOOST_CHECKOUT_TERMS` — the approved published snapshot JSON.
- `LK1_RA_BOOST_CHECKOUT_RETURN_URL` — `https://padlhub.ru/lk-test` or
  `https://padlhub.ru/lk`; the only browser return targets.
- `vivacrm_access_token` / `vivacrm_token_expires_at` — the existing service
  credential used only for readback and instance scans.

The route is not a booking grant. Booking an event with the purchased Boost still
uses the ordinary subscription booking route and needs a separate, approved
entitlement decision for the add-on. This packet confirms the purchase write
(creation of the exact Viva order) and its payment/activation evidence, not a
live provider payment or a production deployment.

## Local evidence

`scripts/tests/raBoostCheckout.test.mjs` drives the exact admission, router and
response functions through a synthetic Viva, Mongo journal and instance feed. It
covers the exact product/price/term, base-subscription and repeat-purchase gates,
idempotent replay, refusal of a second open attempt, ambiguous dispatch and
recovery, payment/activation separation, foreign orders, refunds, mismatched
amounts/owners/products, frozen/early/expired instances, the absence of limit
ledger writes, disabled configuration and the exact-graph composer. Results are
LOCAL. Provider, staging and production evidence remain separate.
