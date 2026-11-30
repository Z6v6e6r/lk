# RA Boost: prepared policy and publication contour (not activated)

This document assembles the inputs that are known and approved today, and marks the
inputs that are still required before a working ЦУП publication. It does not invent
benefit or limit rules.

Since #539 merged, the benefit and limit rules are confirmed for the ordinary РА
contour: 8 active bookings, 60 game minutes per day, 30% on additional game time,
50% on group training and tournament, and 50% money discount on ПРО without a free
visit. The exact station/service scope list and a working ЦУП adapter are still
missing; the builder below refuses an empty scope list.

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

## Sale mode, base subscriptions and scopes

`saleMode` is mandatory and decides whether another subscription is required:

- `STANDALONE` (#539): РАбуста is a weekly product in its own right; a purchase
  requires no other subscription. See
  [RA_BOOST_STANDALONE_CONTRACT.md](RA_BOOST_STANDALONE_CONTRACT.md).
- `ADDON`: a purchase requires a current `ACTIVE` instance of one of the
  `baseProducts`.

`baseProducts` maps approved Viva product IDs to one of `residency`, `friendship`,
`friendship-2`, `ra`. It may be empty only in `STANDALONE`; a populated map still
applies to users who hold one of those products.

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
node scripts/ra_boost/build_terms.mjs build PRODUCT.json SCOPES.json VALID_UNTIL_ISO terms.json
node scripts/validate_ra_boost_terms.mjs terms.json
```

`build_terms.mjs` derives provider facts only from the exact Viva card, uses the
confirmed base products (РА, Резидентство, Дружба) and requires an explicit
station/service scope file. It computes `publicationDigest` over the canonical policy
without the digest field. The validator and the Node-RED checkout both reject a
policy whose digest no longer matches.

The validator reuses the approved `readPilotRaBoostPolicy` reader and additionally
requires the exact product, 880 000 minor units, seven days, tenant `iSkq6G`,
`saleEnabled=true` and a current validity window. It returns a stable
`termsSha256` to pin in `LK1_RA_BOOST_CHECKOUT_TERMS`.

## Still required

- owner confirmation of the standalone product contract (#539) before any sale;
- approved benefit/limit matrix for the eight screens;
- approved daily-limit and PRO interaction;
- isolated ЦУП instance, credentials and a non-preview adapter;
- eight-screen acceptance fixtures with expected prices and limits;
- explicit real-payment approval for any provider smoke.

Until then the correct product state is: purchase route code present, new orders
closed, booking rights not granted.
