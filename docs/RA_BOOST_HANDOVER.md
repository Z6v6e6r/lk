# RA Boost handover (RC1 intake)

Status: **NO-GO for the full commercial contour.** The purchase write, payment
evidence and activation evidence are implemented and locally verified. Booking
entitlement, the working ЦУП policy and the storefront flow are blocked by missing
approved inputs listed at the end. New orders are disabled by default:
`LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED=false`.

## Exact source

- Repository: `Z6v6e6r/lk`
- Branch: `codex/ra-boost-commerce-20261129`
- HEAD: `28e353441da74519bf2eae3e283953c26d65d8d7`
- Stack base: `codex/lk1-sequential-checkout` (PR #522), base commit `de13c4ef`
- PR: https://github.com/Z6v6e6r/lk/pull/540 (Draft)
- Delta over #522: three commits, 9 files, +1735 lines
  (`git diff --stat de13c4ef..28e35344`)

## Changed files and checksums (sha256)

```
439b66e914028bcb56c26aff2a16fa747863cbe13cc1190cd05ac10e05cae401  scripts/nodered_ra_boost_checkout_nodes/contract.js
c20f65a02af1ed75b1097811b714691245f48ee98207a5ecc132d5122f5c3f77  scripts/nodered_ra_boost_checkout_nodes/options.js
96718b6983649e9d7175b06e1e3d79e4883635e50efd3d127287eddf19343607  scripts/nodered_ra_boost_checkout_nodes/prepare.js
d8f6c86327ba4f027717a111c07a326018e4fd13c33e365cafbe762bb195b415  scripts/nodered_ra_boost_checkout_nodes/router.js
0a34c588937edb6dbf03f4f16263b53096f198d6f8a8e1d42e01917d0e3170a5  scripts/patch_nodered_ra_boost_checkout.mjs
d347db8a605fbf6ad6c1b37760150daa44a752157418d9961543b4a8c7ed273d  scripts/tests/raBoostCheckout.test.mjs
75060138ce570b62e326ab5e582e1fe83bdf6b63074b4a2b80a439763a96c58e  docs/RA_BOOST_CHECKOUT.md
f4f0b3630c8dd54c3475efbeecd44263a318e47ce8307d1634551bc53f273864  package.json
```

The composed Node-RED candidate is **not included**: it must be built from a fresh
authorized preimage of the target flow, and no target preimage/RC0 manifest was
available in this session. Compose with:

```sh
node -e "const fs=require('fs');import('./scripts/patch_nodered_ra_boost_checkout.mjs').then(m=>{const r=m.composeRaBoostCheckout(fs.readFileSync(process.argv[1]),process.argv[2]);fs.writeFileSync(process.argv[3],r.candidateBytes)})" PREIMAGE.json DEPLOYMENT_ID CANDIDATE.json
```

The composer rejects a missing `lk_subscription_booking_find_20260804` anchor,
route overlaps, duplicate ids and any preimage drift. Record the candidate SHA-256,
the exact-graph contract and the preimage SHA-256 in the release packet.

## Configuration

| Key | Value |
| --- | --- |
| `LK1_RA_BOOST_CHECKOUT_ENABLED` | `true` only on the reviewed target |
| `LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED` | `false` until policy/entitlement approval |
| `LK1_RA_BOOST_CHECKOUT_TERMS` | approved published snapshot JSON (see policy doc) |
| `LK1_RA_BOOST_CHECKOUT_RETURN_URL` | `https://padlhub.ru/lk-test` or `https://padlhub.ru/lk` |
| `vivacrm_access_token` / `vivacrm_token_expires_at` | existing service credential; readback only |

MongoDB: one collection `lk_ra_boost_checkout_ops`, one document per
tenant+client+product. No index migration is required. Do not grant the route write
access to `lk_subscription_daily_booking_ops`.

## Activation order

1. Compose and review the exact-graph candidate against the target preimage.
2. Install with `ENABLED=true`, `NEW_ORDERS_ENABLED=false`. Only status and
   existing-attempt servicing are live.
3. Verify `status` on a synthetic pre-seeded `HELD`/`PAID` attempt and confirm no
   new provider POST.
4. Enable `NEW_ORDERS_ENABLED=true` only after the approved policy publication and
   booking entitlement are in the release.
5. Smoke: one purchase, one payment, one activation, one booking; no duplicate
   order and no limit-ledger write.

Rollback: set `NEW_ORDERS_ENABLED=false` (existing attempts remain serviceable),
restore the previous flow bytes, keep the journal rows. Do not delete an open order
while a provider transaction may be payable.

## Evidence

- LOCAL: 26/26 tests with a real isolated MongoDB 7.0.24 on loopback, including
  equal/different-key concurrency, restart, PAID-delay, sale-disable,
  stale-`ACTIVE` re-read, frozen/refund/cancel, reconciliation pagination,
  historical-order rejection, late create response and full Viva response matching.
- CI: the previous HEAD `e506e9bd` passed the LK1 exact-head gate; run the gate again
  on `28e35344`.
- No provider payment, deployment, publication or booking was performed.

## Missing inputs (blockers)

1. Approved per-screen benefit matrix for the eight LK1 surfaces (open-game create,
   join, group training, tournament, and the remaining approved variants): coverage,
   final price, visit write-off or surcharge, PRO exceptions. Only preview pricing
   exists in `raBoost.js`; it is explicitly not a booking entitlement.
2. Approved daily-limit semantics for the add-on: whether it consumes the base
   plan's daily slot, can cover an event when that slot is used, and how PRO/friendship-2
   limits interact.
3. A working (non-preview) ЦУП publication adapter, an isolated ЦУП instance and
   credentials. #157 is advisory-only and rejects publication by design; there is no
   approved `benefitRules`/`createGame`/`joinGame` policy for this product.
4. RC0 production flow preimage/manifest and the authorized target, needed for the
   minimal delta and candidate checksums.
5. The `/sub_hab` entry contract and the eight-screen acceptance fixtures with
   expected prices/limits.
6. A separately approved real-payment scenario and Viva test account.

Until items 1–3 are supplied, enabling `NEW_ORDERS_ENABLED` or booking rights would
invent money rules. Sales stay closed; the payment contour is ready for review.
