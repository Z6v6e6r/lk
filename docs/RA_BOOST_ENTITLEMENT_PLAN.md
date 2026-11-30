# RA Boost booking entitlement plan (not implemented)

Status: **blocked** on the approved benefit/limit matrix and the working ЦУП
publication. This document records the exact integration points and invariants so
the entitlement can be implemented without re-deriving the product rules. No booking
router is changed by the current packet, and sales stay closed
(`LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED=false`).

## Current decision path

- Browser entry for subscription bookings: `POST /lk/subscription-bookings`
  (`fn_subscription_booking_prepare.js`), covering join and split-create preflight.
- Open-game creation has its own games/split routers; the eight-screen matrix spans
  both families.
- `findOwnedSubscriptions(exercise, clientSubscriptionId)` (router line ~1000)
  resolves the selected instance against the exercise.
- `resolvePlanKey` / `compatibilityPlanKey` (~1151/1157), `PLAN_CATEGORIES` (~1187)
  and `resolveLimitMode` (~1205) decide category permission and daily-limit mode.
- Managed subscriptions take the `shared_day` branch (~2699–2740) and a server
  decision with `money.finalPriceMinor` (~700); paid joins already support a
  positive benefit price (~3241).
- Daily usage is claimed in `lk_subscription_daily_booking_ops` and finalized by the
  existing finalize node.

## Proposed design (least invasive)

1. Keep the **base plan** as the booking subscription. Never map the weekly Boost
   product into `PLAN_PRODUCT_IDS` or `PLAN_CATEGORIES`: that would silently change
   ordinary RA and other plans.
2. Resolve an active Boost server-side by actor + exact product (not from a client
   flag). Accept an optional explicit instance reference only if it matches the
   server-resolved instance.
3. Add a separate evaluator, `raBoostBookingDecision(ctx)`, before the category/limit
   checks in the exercise step and in create preflight:
   - verify instance ownership, exact SKU and a non-terminal expiry;
   - verify payment and activation by reading `lk_ra_boost_checkout_ops` **and** the
     exact Viva transaction and linked instance (journal alone is not proof);
   - verify term covers the event date and the scope/station/direction/type;
   - resolve the base plan and remaining daily slot from the same Viva snapshot and
     `lk_subscription_daily_booking_ops` the ordinary path uses;
   - apply the approved preview coverage and participation formula
     (`pilotRaBoostCoverage` / `pilotRaBoostCandidate`) and the PRO and
     `activeCount > 8` guards;
   - return `{ eligible, coverage, finalPriceMinor, usageUnits, limitMode, reasons }`.
4. The booking consumes the **base plan's** daily operation. The Boost never inserts
   an extra daily row, never resets a limit and never grants a second event on a day
   where the base plan has none.
5. If `finalPriceMinor > 0`, reuse the existing paid-join payment path; the Boost
   purchase is not itself the participation payment. The booking must not create a
   new Boost order.
6. Reject on any of: foreign instance, wrong SKU, unpaid, unactivated, frozen,
   expired, out-of-scope station/type/direction, disallowed category, exhausted
   daily slot, PRO exclusion, ambiguous operations, missing base subscription.

## Required approved inputs

- Per-screen benefit matrix: coverage (minutes/events), final participation price,
  visit write-off or surcharge, and PRO exceptions for open-game create, join, group
  training, tournament and the remaining approved variants.
- Exact daily-limit interaction: whether the add-on consumes the base slot, what
  happens when the slot is already used, and friendship-2/PRO interactions.
- Paid-join rules for a positive participation price (who charges it, when, and how
  a failed payment releases the slot).
- Eight-screen fixtures with expected decisions and prices.

## Test matrix (per route)

For each of the eight screens, cover: eligible base plan; no base plan; foreign
instance; wrong SKU; unpaid; unactivated; frozen; expired; out-of-scope station/type;
disallowed category; slot already used; PRO allowed/forbidden; `activeCount > 8`;
positive and zero final price; duplicate request; limit ledger unchanged except the
single base-plan operation; no new Boost order.

## Rollout

Shadow-compare the evaluator with the approved preview outputs first; then enable a
single route behind an owner-controlled flag, with the purchase route still
`NEW_ORDERS_ENABLED=false` for public sales. Enabling booking rights before the
policy publication is not permitted.
