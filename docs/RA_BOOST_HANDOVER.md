# RA Boost handover (RC1 intake)

Status: **NO-GO for the full commercial contour.** The purchase write, payment
evidence and activation evidence are implemented and locally verified. Booking
entitlement, the working ЦУП policy and the storefront flow are blocked by missing
approved inputs listed at the end. New orders are disabled by default:
`LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED=false`.

## Exact source

- Repository: `Z6v6e6r/lk`
- Branch: `codex/ra-boost-commerce-20261129`
- Exact HEAD: recorded in the handover comment on PR #540 after each push.
- Stack base: `codex/lk1-sequential-checkout` (PR #522), base commit `de13c4ef`.
- PR: https://github.com/Z6v6e6r/lk/pull/540 (Draft)
- Delta over #522: see `git diff --stat de13c4ef..HEAD` (five commits).
- Entitlement integration plan (not implemented, blocked):
  [RA_BOOST_ENTITLEMENT_PLAN.md](RA_BOOST_ENTITLEMENT_PLAN.md).

## Changed files and checksums (sha256)

```
439b66e914028bcb56c26aff2a16fa747863cbe13cc1190cd05ac10e05cae401  scripts/nodered_ra_boost_checkout_nodes/contract.js
c20f65a02af1ed75b1097811b714691245f48ee98207a5ecc132d5122f5c3f77  scripts/nodered_ra_boost_checkout_nodes/options.js
96718b6983649e9d7175b06e1e3d79e4883635e50efd3d127287eddf19343607  scripts/nodered_ra_boost_checkout_nodes/prepare.js
d8f6c86327ba4f027717a111c07a326018e4fd13c33e365cafbe762bb195b415  scripts/nodered_ra_boost_checkout_nodes/router.js
0a34c588937edb6dbf03f4f16263b53096f198d6f8a8e1d42e01917d0e3170a5  scripts/patch_nodered_ra_boost_checkout.mjs
ed92bf8cfffaf931ee9c716ab0a3d48670a1243e43dd1ebb5f1d9abc0ca8d727  scripts/tests/raBoostCheckout.test.mjs
b4c05a5857b480735ef276482a7b3c053532af8cfbf08a91564919fd35cb5eb5  scripts/validate_ra_boost_terms.mjs
2701e00045a6260dd68fa9fe912eb622a4f258358077b3292aa496ea83246f1a  scripts/tests/raBoostTerms.test.mjs
1d0ee102ab0f7728fbcef173076516ada7272e4f8057ac38931cff1afd7733b4  package.json
997b3eecfd6bcb460d2d0c1616a7e98919a0fd5730ff39c9289a35b159350e2d  docs/RA_BOOST_CHECKOUT.md
1b9fd55546ce721a4a4ea3fdec3d7ec69539b9cb37a89a65a6125a24655714eb  docs/RA_BOOST_POLICY.md
4b08b45d7d1a0af0c02b083abc1ebcaf182ba4c5bc6f35519aff93deaf098001  docs/RA_BOOST_ENTITLEMENT_PLAN.md
```

A dry-run composition against the available 147 snapshot
`147-source-20261120T083944Z.flow.json` (2026-11-20, not current RC0) succeeded:

- preimage SHA-256 `a490eaa815ee3c3a28c727a92faa27971c4fb8defcfb3fb895ebf824069041dd`
- candidate SHA-256 `7d3a12a87cbf789c0b1b7e66d3df1c8e146e669980ab6e8f60ef0ea47aefd086`
- 5 678 → 5 693 nodes (+15), exact-graph contract validated, anchor and Mongo client present.

The composed Node-RED candidate is **not included**: it must be rebuilt from the
actual RC0 preimage of the target flow, and no current RC0 manifest was available. Compose with:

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

Validate the terms before installation:

```sh
node scripts/validate_ra_boost_terms.mjs APPROVED_TERMS.json
```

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

- LOCAL: 30/30 tests (28 checkout + 2 terms) with a real isolated MongoDB 7.0.24
  on loopback, including equal/different-key concurrency, restart, PAID-delay,
  sale-disable, stale-`ACTIVE` re-read, frozen/refund/cancel, reconciliation
  pagination, foreign/historical-order rejection, closed replay, late create
  response, full Viva response matching and the terms validator.
- CI: `test:ra-boost-checkout` and `test:ra-boost-terms` are part of
  `test:subscription-critical-matrix`, which the LK1 exact-head gate runs. The
  real-Mongo part needs a loopback Mongo URI and is skipped when absent.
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
   approved `benefitRules`/`createGame`/`joinGame` policy for this product. The
   available 147 snapshot `147-source-20261120T083944Z` contains no `RA_BOOST`
   terms, preview nodes or product mapping, so there is no published snapshot on the
   target to reuse.
4. RC0 production flow preimage/manifest and the authorized target, needed for the
   minimal delta and candidate checksums.
5. The `/sub_hab` entry contract and the eight-screen acceptance fixtures with
   expected prices/limits.
6. A separately approved real-payment scenario and Viva test account.

Until items 1–3 are supplied, enabling `NEW_ORDERS_ENABLED` or booking rights would
invent money rules. Sales stay closed; the payment contour is ready for review.
