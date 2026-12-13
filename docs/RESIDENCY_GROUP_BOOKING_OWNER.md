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

Old path: a legacy or cached client calls the same native route without
`msg._residencyGroupCheckout`. With the GROUP checkout flag enabled, the
dispatch node checks whether the exact target (tenant, Viva provider client and
exercise) is already present in `groupC06.binding`; only then it refuses the
request with `409 RESIDENCY_GROUP_WRITER_EXCLUDED` before either
`booking_create` or `lk1_transaction_create`. It cannot create a second
booking or a separate SERVICE checkout beside the claimed order.

All other group bookings keep the native route: another exercise, another
client, an ordinary subscription or a flag-off deployment. The fence does not
use a client price and does not need the product id. A malformed scope fails
closed, and a store read error is handled by the existing pending/503 path.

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
  flag-gated `hasGroupClaim` lookup and `RESIDENCY_GROUP_WRITER_EXCLUDED`
  fence.
- `scripts/tests/residencyLifecycleGateway.test.mjs`: exact claimed target
  refusal, another target/flag-off/ordinary pass-through and C06 disclosure.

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

## Residual boundary

- The fence covers the reviewed `/lk/subscription-bookings` graph only. A
  writer outside that graph is out of scope and must be controlled by the
  release decision.
- A simultaneous legacy write that lands before the claim is caught by the
  native history read (`RESIDENCY_GROUP_ALREADY_BOOKED`); Viva duplicate
  validation remains the last provider guard. Source-only tests cannot prove
  that provider behaviour.
- No live Viva, CUP or bank operation was performed for this delta.
