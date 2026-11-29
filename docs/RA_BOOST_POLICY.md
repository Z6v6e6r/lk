# RA Boost: prepared policy and publication contour (not activated)

This document assembles the inputs that are known and approved today, and marks the
inputs that are still required before a working ЦУП publication. It does not invent
benefit or limit rules.

## Exact product mapping

| Field | Value |
| --- | --- |
| Tenant | `iSkq6G` |
| Provider | VIVA |
| Product ID | `aa5f492e-17d1-4f02-be28-16dad1660f84` |
| Normalized Viva name | `рабуста` (`РАбуста`) |
| Amount | `880000` minor units (8 800 RUB) |
| Validity | 7 days; `validityMonths` must be absent |
| Sale | `saleEnabled=true`; not `onlyInternalSale`; `showToUser != false` |
| Type / restrictions | exact `providerFacts` from the approved snapshot: `activationDays`, `type`, `variant`, `appliesTo`, studio/direction/type limitations; no day/time limitations |

The LK route re-reads the Viva product card and rejects any name, price, term,
monthly alias, sale flag or provider-fact drift.

## Base subscriptions and scopes

`baseProducts` maps approved Viva product IDs to one of `residency`, `friendship`,
`friendship-2`, `ra`. A purchase requires a current `ACTIVE` instance of one of
those products.

`scopes` is the approved station/event list:

- `NEW_GAME` / `EXISTING_GAME`: `stationId` + master-service UUID;
- `GROUP_TRAINING` / `TOURNAMENT`: `stationId` + direction number.

The concrete station/event values are not in this repository; they must come from
the approved eight-screen matrix.

## Repeat purchase and limits

- Repeat purchase: only after the current Boost instance expires. One
  tenant+client+product lock is authoritative; `DISPATCHING`, `UNRESOLVED`,
  `HELD`, `PAID` and `ACTIVE` all block a new order.
- Limits: the purchase never writes `lk_subscription_daily_booking_ops` and never
  resets or extends a daily allowance.
- Booking-time consumption of the base plan's slot is **not** specified yet and is a
  blocker (see below).

## Benefit rules

The only codified add-on rules are the approved pilot preview in
`scripts/nodered_subscription_price_preview_nodes/raBoost.js`: coverage derived from
the base plan, PRO exceptions, the `activeCount > 8` guard, and the 30% reduction of
the uncovered participation part. These rules are used for **preview and pricing
evidence only**. They are not a booking entitlement, and this packet does not copy
them into the booking routers.

A working ЦУП policy needs the approved `benefitRules`, `createGame`, `joinGame`
and limit fields from the product owners. Publication of an add-on with enabled
benefits is currently rejected by construction: the #157 adapter is
`ADVISORY_ONLY`, publishes no runtime projection and throws
`RA_BOOST_PREVIEW_ONLY` for a command.

## Publication procedure (to rehearse in an isolated ЦУП)

1. Create the draft type (code `ra-boost-7d`) and provider binding to the exact VIVA
   product with `PRODUCT_CANDIDATE`/verified evidence as required by the chosen
   adapter.
2. Attach the approved `baseProducts`, scopes, provider facts, validity and
   `benefitRules` version; compute the publication digest.
3. Run the preview and compare every blocked reason. A working adapter must validate
   benefits/limits rather than bypass them.
4. Publish only in an isolated ЦУП with a dedicated Mongo principal and the command
   flag disabled elsewhere; keep LK `NEW_ORDERS_ENABLED=false` until the publication
   and booking entitlement are verified together.
5. Record the publication digest, policy version, tenant, product, scope list and
   validity window in the LK terms snapshot.

Recovery: keep the last known-good publication and the LK terms snapshot; on drift
or a failed rehearsal, disable `NEW_ORDERS_ENABLED`, restore the previous terms and
flow, and preserve `lk_ra_boost_checkout_ops` for reconciliation. Publication must
not be rolled back by deleting provider evidence.

## Machine check

```sh
node scripts/validate_ra_boost_terms.mjs APPROVED_TERMS.json
```

The validator reuses the approved `readPilotRaBoostPolicy` reader and additionally
requires the exact product, 880 000 minor units, seven days, tenant `iSkq6G`,
`saleEnabled=true` and a current validity window. It returns a stable
`termsSha256` to pin in `LK1_RA_BOOST_CHECKOUT_TERMS`.

## Still required

- approved benefit/limit matrix for the eight screens;
- approved daily-limit and PRO interaction;
- isolated ЦУП instance, credentials and a non-preview adapter;
- eight-screen acceptance fixtures with expected prices and limits;
- explicit real-payment approval for any provider smoke.

Until then the correct product state is: purchase route code present, new orders
closed, booking rights not granted.
