# Residency GROUP — booking owner and legacy-writer fence

Scope: ECP #13 / BOOKING V2 D2 (B5), LK #587, #459/#460. This note records the
source boundary for the separate GROUP release. It is not an installation,
activation or production decision.

## Single owner

The native LK1 booking route is the only writer of a group booking and of its
SERVICE transaction:

- `POST /lk/subscription-bookings` enters
  `fn_subscription_booking_prepare.js` and `fn_subscription_booking_router.js`.
- `prepareBookingCreate` is the only place that calls
  `POST /api/{v1|v2}/exercises/{exerciseId}/bookings`. For a Residency GROUP
  booking it sends `paymentType=ON_PLACE` and no `clientSubscriptionId`, then
  confirms the exact booking through Viva readback.
- The SERVICE checkout is created by the same native graph at
  `lk1_transaction_create`; C06 never posts a provider booking or transaction.
- C06 only records the order binding/attempt, verifies the same target, price,
  right and booking, and grants the native step (`advance`). A replay returns
  the original operation, not a second dispatch.

The GROUP custom nodes are therefore a gate, not a second owner.

## Old and new scenario

New path: the return page calls `POST /lk/subscription-bookings` with
`residencyOrderId` + `quoteId`. The GROUP entry issues the order-bound quote,
the claim creates `groupC06.binding`, and only then does the native router run.

Old path: a legacy or cached client calls the same native route with a Residency
GROUP product but without `msg._residencyGroupCheckout`. With the GROUP
checkout flag enabled, the dispatch node now refuses that request with
`409 RESIDENCY_GROUP_WRITER_EXCLUDED` before either `booking_create` or
`lk1_transaction_create`. It cannot create a second booking or a separate
SERVICE checkout beside the claimed order.

Ordinary group bookings use another subscription product and keep the native
route unchanged. The fence is decided from the server context
(`ctx.lk1.rule.productId`, `ctx.lk1ProductIdentity.productId` or the legacy
`ctx.residencyContext`), not from a client price.

## Existing booking and repeat

- The native booking history read is the authority for an already existing
  booking. For a C06 request, `addGroupExistingBookingCheck` returns
  `409 RESIDENCY_GROUP_ALREADY_BOOKED`; the finish stage passes that result to
  the return page and does not create the SERVICE checkout.
- `begin()` allows a retry after `FAILED`/`RELEASED`, but keeps blocking when a
  prior operation is still unresolved or a confirmed operation attempted a
  payment without a transaction id. A completed and paid prior booking is
  decided by the same Viva history read.
- The C06 receipt reader returns `BOOKING_CONFIRMED` only after the exact
  booking and its SERVICE payment are read back. `UNKNOWN` never authorises a
  second POST.

## Delta in this branch

- `node-red/custom-nodes/residency-lifecycle-api/residency-lifecycle-node.cjs`:
  scoped `RESIDENCY_GROUP_WRITER_EXCLUDED` fence and exported predicate.
- `scripts/tests/residencyLifecycleGateway.test.mjs`: legacy Residency writer
  refusal, ordinary group pass-through and C06 disclosure.

No common payment, activation, quote or existing-booking code was changed.

## Targeted checks

| Check | Result |
| --- | --- |
| `node --check node-red/custom-nodes/residency-lifecycle-api/residency-lifecycle-node.cjs` | OK |
| `node --test scripts/tests/residencyLifecycleGateway.test.mjs` | 14/14 |
| `node --test scripts/tests/residencyLifecycleProvider.test.mjs` | 28/28 |
| `git diff --check` | OK |

The graph-level `C06_TEST_GRAPH` run and Viva/bank effects are not repeated
here; #587, #590 and A1 keep their accepted isolated results. Production still
requires the separate A1/H2 decision, the exact flags and an operator window.
