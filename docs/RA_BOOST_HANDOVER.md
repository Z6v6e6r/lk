# RA Boost handover (final integration)

Status: **source ready for independent intake; new orders closed.** The complete
release packet, exact source, policy, entitlement, Node-RED delta, parameters,
evidence, blockers and rollback are in
[RA_BOOST_RELEASE.md](RA_BOOST_RELEASE.md). Checkout mechanics are in
[RA_BOOST_CHECKOUT.md](RA_BOOST_CHECKOUT.md).

## Standalone product contract

**Approved by the owner on 2026-11-30** as a standalone weekly РА pass: 8 800 ₽,
7 days, 30 visits, no other subscription, 8 active bookings, 60 game minutes/day, 30%
overage, 50% group/tournament, ПРО 50% money discount without a free visit, ordinary
first-visit rules, own instance accounting, repeat purchase only after the term, and no
daily-limit reset on purchase. **ADDON is not part of this release**: the package
refuses to build it and `verify` rejects it.

The scope must be derived from confirmed Viva data and approved by the owner;
`scope_proposal.mjs` does that and never widens it automatically. Contract, parameters
and evidence are in [RA_BOOST_STANDALONE_CONTRACT.md](RA_BOOST_STANDALONE_CONTRACT.md).
Sales remain off until the remaining gates close.

## What changed since RC1

- #540 is merged with current `main` (#539). The integration branch is
  `codex/ra-boost-final-integration`.
- The `/sub_hab` storefront no longer creates a РАбуста order through the direct
  Viva browser path. `createRaBoostPayment` calls the private
  `/lk/subscriptions/ra-boost/purchase` and `/status` routes; the route is the single
  LK-owned writer.
- The route terms now require a canonical `publicationDigest`; a changed policy field
  is rejected by both the validator and the Node-RED contract.
- A policy builder accepts only the exact Viva card and an approved station/service
  scope file. It rejects inferred coverage and empty scopes.
- New ingress locations and separate purchase/status quotas are prepared.
- `finalize_graph.mjs` emits the launcher and cancellation-worker SHA parameters and
  the rollback pair for the final composed graph.
- New checkout/terms/contract/ingress tests are mandatory in the critical matrix.

## Current safe configuration

```text
VITE_SUB_HAB_RA_BOOST_SALE=false
LK1_RA_BOOST_CHECKOUT_ENABLED=false
LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED=false
```

Do not enable new orders until the approved scope file, the exact current preimage,
the final graph SHA, the ЦУП publication and the real-payment approval exist. The
blocker list is in the release packet.

## Evidence on this head

LOCAL: 36/36 checkout tests on an isolated MongoDB, 7/7 terms+builder, 10/10
commercial contract+single-writer+gate+ingress, 6/6 isolated-ЦУП publication,
16/16 checkout scenarios on a real Node-RED process with an isolated MongoDB and a
synthetic Viva, 7/7 release-package parity/install/rollback, 4/4 scope proposal, 151/151 critical matrix,
`tsc -b` clean. CI on `41ea61e3` passed the LK1 exact-head gate (7m42s) with the
real-Mongo checkout case and monthly-mongodb. No provider payment, booking,
deployment or real ЦУП publication was performed.

## Still blocked

1. Benefit usage on the exact 147 graph (game create/join, group training,
   tournament, free visit, surcharge, daily limit, ПРО) — the reviewed 5 825-node
   preimage is absent locally, so those scenarios were **not** replayed. This is a
   mandatory open check, therefore NO-GO for commercial acceptance.
2. Owner confirmation of the standalone product contract.
3. Approved station/service scope file and the production isolated ЦУП adapter.
