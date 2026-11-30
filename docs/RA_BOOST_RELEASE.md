# RA Boost final release packet

Status: **source integrated, new orders disabled, handover ready with recorded blockers.**
РАбуста is Viva product `aa5f492e-17d1-4f02-be28-16dad1660f84`: 8 800 ₽, 7 days,
30 visits, 1 activation day, no freeze. The product may be sold only with an active
base subscription and only through the single server-owned checkout.

## 1. Exact source

| Item | Value |
| --- | --- |
| Integrated branch | `codex/ra-boost-final-integration` |
| Integrated source HEAD | `41ea61e3` (the PR head adds this evidence and gate assertion) |
| Draft PR | #544 |
| #540 reviewed source | `834aae92c7b61902f408b82322246f2b8e0608df` |
| Main merged into it | `060cfcd3` (merge of #539), 2026-11-30 |
| #541 candidate head | `ba1350f5cd72f75c2978f7c4ec86e7d53e09eff9` |
| #542 candidate head | `a3871fc08026eb7a48f29cbd0e70479dbe167607` |
| Product | `aa5f492e-17d1-4f02-be28-16dad1660f84` |
| Amount | `880000` minor units (8 800 ₽) |
| Term | 7 days from activation; `validityMonths` absent |

Integration base for the release owner: this branch is built on the `main` line that
contains #539 (`060cfcd3`), while the protected LK frontend baseline recorded by the
residency contour is `9fb552de` ("Show #543 active expiry on installed LK1", child of
`d1e289bb`). The two lines share the merge base `f0de6ab9` but neither contains the
other, so the final candidate is the release owner's composition of
`9fb552de` + this delta. The delta's storefront files
(`zeroCheckoutPayment.ts`, `raBoostCommercialContract.ts`) are the only places a
conflict is plausible; the Node-RED, policy, nginx, ЦУП and package files are new or
additive. No competing change was made in the residency worktree.

The integration merges current `main` (which already contains #539 and the
`/sub_hab` sale) with the #540 checkout route. No production deployment, provider
payment, booking or ЦУП publication was performed. The existing profile-resolution
mechanism, Residency v2/v3 and CUP #162 changes are untouched; #533 is not merged
into this source.

## 2. P0.1 — one checkout owner

**Decision: the #540 Node-RED route is the only LK-owned writer for РАбуста.**

| Entry | Before | After |
| --- | --- | --- |
| `/sub_hab` card / Zero checkout | Browser `POST /end-user/api/v1/iSkq6G/transactions` via `apiBuySubscroption` | `POST /lk/subscriptions/ra-boost/purchase` on the private route |
| Status / return / refresh | Local marker + direct provider read | `POST /lk/subscriptions/ra-boost/status` |
| Event card / LK pilot | No new order; requires a pre-existing order id | Unchanged; preview only |
| Direct provider request | Outside LK control | Not an LK entry; see blocker 7 |

`src/components/subscription-storefront/zeroCheckoutPayment.ts` branches to
`createRaBoostPayment` before the ordinary direct-product path. The route owns:

- one Mongo document per tenant + client + product in `lk_ra_boost_checkout_ops`,
  `_id` independent of `Idempotency-Key`;
- `DISPATCHING`, `UNRESOLVED`, `HELD`, `PAID`, `ACTIVE` states that block a new order;
- stable `Idempotency-Key` (`zero-<uuid>`) and resume of the same held link;
- `PAID` fencing until the exact Viva instance is active;
- `202 UNKNOWN` reconciliation by owner/product/amount/attempt window;
- fresh payment, owner, amount and SKU read-back before a link;
- sale-disable servicing of existing attempts and status.

The former browser Web-Lock/localStorage custody remains only as a UX guard; it is
not the purchase authority. The new client never calls `apiBuySubscroption` for
РАбуста. Ingress is two exact POST locations before the static `^~ /lk/` prefix
(`scripts/nginx/lk-subscription-ra-boost-location.conf`), with separate purchase and
status quotas.

Competition evidence: 28 checkout tests on a real isolated MongoDB 7.0.24 include
equal/different-key concurrency, restart, PAID-delay, disable, stale `ACTIVE`,
frozen/refund/cancel, foreign/historical order and late response. Every LK entry now
serializes through the same document. A provider-level direct request remains
outside this lock (blocker 7); sales therefore stay closed until the residual risk is
accepted.

## 3. P0.2 — policy and publication

Confirmed rules from merged #539 and #339/#521:

| Rule | Value |
| --- | --- |
| Sale mode | `STANDALONE` (#539, no other subscription) or `ADDON` (active base instance); owner confirmation pending, sales stay off |
| Limits | exactly the ordinary РА rules; purchase never writes the daily ledger |
| Free/open-game | ordinary РА: 8 active bookings, 60 game minutes/day |
| Group/tournament | ordinary РА: first event of the day under РА rules |
| Money discount | 30% on additional game time; 50% on group training and tournament |
| ПРО | 50% money discount, no free visit |
| Repeat purchase | only after the current Boost instance ends |
| Stations/events | only the approved eight-screen scope list (not in Git) |

The policy reader is `scripts/nodered_subscription_price_preview_nodes/raBoost.js`.
#157 remains advisory-only; no preview-only adapter was copied into runtime.

Publication snapshot is built from the exact Viva card and an approved scope file:

```sh
node scripts/ra_boost/build_terms.mjs build PRODUCT.json SCOPES.json 2026-12-31T00:00:00Z terms.json
node scripts/validate_ra_boost_terms.mjs terms.json
```

The builder rejects name, price, term, activation, sale flag, studio/day/time limits,
direction/type drift, empty scopes and a past validity. The snapshot carries
`publicationDigest = sha256:<canonical policy without the digest>`; both the validator
and the Node-RED contract reject a mismatched digest. `baseProducts` contains the
confirmed IDs for РА, Резидентство and Дружба.

Publication contract: `scripts/ra_boost/publish_policy.mjs` publishes only into an
isolated ЦУП origin (loopback, RFC1918 or `.test`), refuses an unvalidated snapshot,
an inferred/empty scope and a target that is not isolated, and verifies the read-back
digest before returning a receipt. `scripts/tests/support/isolatedCup.mjs` implements
the contract the production adapter must provide: an allowlisted VERIFIED SKU mapping,
digest recomputation, versioning, idempotent republication, suspend/restore and
read-back.

Evidence (LOCAL/stand): a validated snapshot publishes with a stable digest,
republication is idempotent and a changed policy is versioned, an unverified SKU, a
drifted digest, empty coverage and inconsistent provider evidence are refused, a
non-isolated target is refused, and suspension stops new sales without deleting a
publication. This proves the procedure; it is not a production ЦУП publication.

**Blockers:** there is no approved station/service scope file in the repository, and
the production ЦУП adapter/instance is still external (the #157 adapter remains
preview-only). No publication was attempted against a real ЦУП.
`LK1_RA_BOOST_CHECKOUT_TERMS` stays empty and `NEW_ORDERS_ENABLED=false` until the
owner supplies the scope file and the isolated ЦУП instance.

## 4. P0.3 — booking entitlement

The entitlement is the merged #539 147 transition, not a preview copy:

- the global plan-rules set gains an exact РА rule for the Boost UUID;
- both booking writers resolve the Boost UUID to `ra`;
- the ordinary РА free-first-group/tournament scopes include the Boost UUID;
- the price/preview router resolves the Boost UUID to the ordinary РА plan;
- both writers and the price calculation use the same free-visit and money-discount
  conditions.

Booking consumes the base plan's normal daily operation. The purchase route writes
only `lk_ra_boost_checkout_ops`; it never resets or extends
`lk_subscription_daily_booking_ops`. `ACTIVE` is never trusted from the journal:
status re-reads the transaction and the linked instance, and a frozen/refunded/
expired instance cannot grant rights.

Parity evidence: the local parity contract tests pass. `verify_graph_benefits.mjs`
additionally executes the rule functions inside a real 147 graph and compares РАбуста
with the ordinary РА product; on the residency-line candidate every comparison is
identical. The full 147 preimage test and any booking execution remain blocked because
the reviewed 5 825-node preimage `f8a6e1d4…` is not present; see blocker 3. No booking
was created.

Audit command (run by the release owner on the final graph):

```sh
node scripts/ra_boost/verify_graph_benefits.mjs /private/final.flow.json --json
```

It exits non-zero when a writer resolves a different plan, when the helper set is
incomplete, when no writer exists or when the plan rule is missing.

### Booking scenario coverage

| Scenario | Evidence on this head | Limit |
| --- | --- | --- |
| CREATE open game | #539 plan rule + router mapping, pure parity test | full 147 preimage test blocked |
| JOIN open game | same router mapping and price rule | same |
| Group training | 50% rule and free-first-event scopes | same |
| Tournament | 50% rule and free-first-tournament scopes | same |
| Free visit | RA rule: 60 min/day, 8 active bookings | synthetic rule only |
| Money surcharge | 30% additional game time, same both writers | synthetic rule only |
| Exhausted limit | purchase never writes the daily ledger; route tests | booking-time rejection not replayed |
| ПРО | 50% money discount, no free visit | synthetic rule only |
| Residency + RA | confirmed base-product map; policy builder accepts | real account not used |
| Expired / frozen / refunded | checkout status closes or blocks rights; tests pass | no real booking cancellation |

No real booking or benefit consumption was performed; the table records what is
proven locally and what still needs the exact graph on an isolated stand.



## 5. P0.4 — interfaces

The sequence is purchase → payment → activation → fresh price → booking:

1. `/sub_hab` shows the 8 800 ₽ / 7-day offer only when the build flag is on and the
   page is the sub_hab catalogue.
2. The dialog reads the Viva card, then calls the route with a durable attempt.
3. The bank link is shown only after the route's exact read-back.
4. On return/refresh/re-entry the local attempt is reconciled by server status; a
   new order is not started while the route lock is open.
5. The booking screen uses the ordinary booking route with the now-active base
   subscription and the server-priced participation; the fresh quote is obtained
   immediately before booking.

Handled: lost response, reload, repeated login (marker is account-bound), price
change (client re-quote plus server exact card), closed sale, exhausted/unavailable
offer. Venue disappearance is handled by the existing booking step; it cannot create
a purchase because purchase and booking are separate.

## 6. P0.5 — Node-RED integration delta and parameters

The final graph is **not** installed and no full independent graph is proposed. The
minimal semantic delta is:

| Source | Change |
| --- | --- |
| #539 | +1 plan rule for the exact UUID; 3 router funcs; 2 plan-rule initializers; price/preview mapping |
| #540 | +15 nodes in one private tab: 2 POST http-in, preflight/options, admission, router, HTTP, Mongo find/insert/update on `lk_ra_boost_checkout_ops`, catch and 2 responses |
| #541 | cancellation worker flow/gateway SHA constants only |
| #542 | launcher profile `schema 14` + `stationPhotoRaBoostSha256` |

Known graph parameters:

```text
#539 preimage (5 825 nodes)   f8a6e1d4732dabab8f4997dd281470b014e63636ad5234aeaa852d0ac153cd47
#539 candidate                 ab2af12dee6cb832142b831e0a8b27215e009d9aac255d74c257f93377d9c01a
#541 rollback gateway          7e26409aad07c8470d5607fa61f91ff872222824fd07a08ee761dc07eaca85f1
#541 post-#539 gateway         c8b5496ac20359720dddd1fa8710d2f58e17d338b895b6722ea343a8a277034f
#542 selector preimage         456695d4998b56f814d69ddc0bb22a2868e97448388cd8038c9b9ba59ec28dbc
#542 profiles preimage         16916e36baed88eb71fa0ef583dfbce67552fb67c145ea7bd560a5c293df02b9
```

A rehearsal on the available 5 678-node snapshot `a490eaa8…` produced 5 693 nodes and
candidate `f71ac56d8d11abf12efb5dda0ef70c3adf93e3762b896cf643fca284f373674c`.
It is **not** the final graph: it predates the #539 generation.

After the owner composes the final graph from the exact current preimage, run:

```sh
node scripts/ra_boost/finalize_graph.mjs FINAL.flow.json PREVIOUS.flow.json GATEWAY.js PREVIOUS_GATEWAY.js
```

It checks exactly one purchase/status route, the product mapping, the checkout store,
the booking anchor and distinct preimage, then emits the launcher `schema 14`
value, `LK1_UNPAID_FLOW_SHA256`, `LK1_UNPAID_GATEWAY_SHA256` and the rollback pair.
Do not publish an unverified graph SHA; do not disable hash checks and do not start
the currently stopped cancellation service.

## 7. P0.6 — tests and evidence

| Evidence | Result |
| --- | --- |
| `test:ra-boost-checkout` + real MongoDB 7.0.24 on 127.0.0.1:27018 | 36/36 |
| `test:ra-boost-terms` (validator + builder) | 8 tests, pass |
| `test:ra-boost-commercial` (contract + single-writer guard + ingress) | 10 tests, pass |
| `test:ra-boost-cup` (isolated ЦУП publication contract) | 6 tests, pass |
| `test:ra-boost-stand` (real Node-RED + isolated Mongo + synthetic Viva) | 16 scenarios, pass |
| `test:ra-boost-release` (package, parity gate, install and rollback) | 7 tests, pass |
| `test:ra-boost-scope` (scope proposal refusals) | 5 tests, pass |
| `test:ra-boost-graph-benefits` (rule audit fails closed) | 4 tests, pass |
| `tsc -b` | clean |
| ESLint on changed files | clean |
| `test:subscription-critical-matrix` | 152/152 on this head (includes all new checkout/terms/contract/ingress/ЦУП tests) |
| parity pure tests | 2 pass, 1 skipped (missing reviewed 5 825-node f8a6 preimage) |
| `npm run build:prod` (sale flag off) | production bundles built successfully |
| Storefront builds | disabled and enabled (`VITE_SUB_HAB_RA_BOOST_SALE`) both build successfully |
| CI on source HEAD `41ea61e3` | [LK1 gate](https://github.com/Z6v6e6r/lk/actions/runs/46313194827) pass 7m42s; monthly-mongodb pass |
| Provider payment / booking / deployment | not performed |

The checkout stand and the package rehearsal also run in the exact-head workflow as the
`check_ra_boost_stand` gate: a pinned `node-red@4.0.9` runtime, the disposable Mongo on
27019, an explicit `node-red --version` precondition, and both suites mandatory. A
skipped or failing stand now blocks the gate instead of hiding in a log.

The new tests are mandatory in `test:subscription-critical-matrix` **and** are listed
explicitly in the LK1 exact-head workflow with
`RA_BOOST_MONGO_URI=mongodb://127.0.0.1:27019/ra_boost_checkout_test` (a second host
mapping to the disposable Mongo 8 service), so CI runs the real-Mongo concurrency
case instead of skipping it. The two stale shadow source
assertions that were red on merged `main` were updated to the current ternary and
read-only guard; no runtime behavior changed.

## 8. Configuration

Disabled (current safe state):

```text
VITE_SUB_HAB_RA_BOOST_SALE=false
LK1_RA_BOOST_CHECKOUT_ENABLED=false
LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED=false
LK1_RA_BOOST_CHECKOUT_TERMS=
```

Enabled after policy, graph and entitlement approval:

```text
VITE_SUB_HAB_RA_BOOST_SALE=true
LK1_RA_BOOST_CHECKOUT_ENABLED=true
LK1_RA_BOOST_CHECKOUT_NEW_ORDERS_ENABLED=false   # install/verify first
LK1_RA_BOOST_CHECKOUT_TERMS=<validated snapshot JSON>
LK1_RA_BOOST_CHECKOUT_RETURN_URL=https://padlhub.ru/lk-test   # or /lk
vivacrm_access_token / vivacrm_token_expires_at = existing service credential
```

Only after a synthetic status/purchase and the approved booking scenario pass may
`NEW_ORDERS_ENABLED` become `true`. The storefront build flag and the route flag are
independent: a build can show the card while the route keeps new orders closed.

## 9. Install and rollback

Install (owner-approved target only):

1. Compose the exact final graph from the current preimage; record preimage/candidate
   SHA and the exact-graph contract:

   ```sh
   node scripts/ra_boost/compose_release.mjs /private/RC0.flow.json /private/ra-boost-release
   ```

   The composer applies #539 parity first and #540 checkout second, refuses a
   non-`f8a6e1d4…` 5 825-node preimage and writes `candidate.flow.json`,
   `contract.json` and `parameters.json` in a new private directory.
2. Produce the entitlement evidence for the composed bytes and validate the terms:

   ```sh
   LK1_RA_BOOST_REVIEWED_SOURCE=/private/RC0.flow.json \
   LK1_RA_BOOST_PARITY_RECEIPT=/private/ra-boost-release/parity-receipt.json \
     node --test scripts/tests/lk1RaBoostParity.test.mjs
   node scripts/validate_ra_boost_terms.mjs terms.json
   node scripts/ra_boost/package_release.mjs verify /private/ra-boost-release
   ```
3. Install `ENABLED=true`, `NEW_ORDERS_ENABLED=false`; build the nginx candidate and
   install the two locations before the static `^~ /lk/` block plus the two limit
   zones:

   ```sh
   sha=$(sha256sum /etc/nginx/conf.d/lk.conf | cut -d' ' -f1)
   node scripts/nginx/prepare_ra_boost_checkout.mjs build /etc/nginx/conf.d/lk.conf /tmp/lk.ra-boost.conf "$sha"
   # backup, install /tmp/lk.ra-boost.conf, add the guard zones, nginx -t, reload
   ```
4. Verify status/HELD on a pre-seeded synthetic attempt and confirm one provider POST.
5. Add the launcher/worker SHA parameters from `finalize_graph.mjs`; deploy the
   storefront with `VITE_SUB_HAB_RA_BOOST_SALE=true` only when new orders are allowed.
6. Enable new orders last; smoke one purchase, one payment, one activation and one
   booking in the authorized test contour.

Rollback:

1. Set `NEW_ORDERS_ENABLED=false`; existing HELD/PAID/ACTIVE attempts remain
   serviceable.
2. Restore the previous graph bytes and the previous launcher/worker SHA pair.
3. Keep `lk_ra_boost_checkout_ops` for reconciliation; never delete an open order
   while a provider transaction may be payable.
4. Rebuild the storefront with the sale flag off; opened tabs may keep the old bundle.

## 10. Blockers to close before enabling sales

1. The storefront bundle must be rebuilt from a clean commit: the current
   `dist/subscription-storefront/release.json` declares `sourceDirty: true` and
   `sourceCommit 7ace4b84`, and the package builder refuses a dirty bundle
   (`STOREFRONT_BUNDLE_DIRTY`) as well as an SRI mismatch.
2. Approved station/service scope for the eight screens. The owner approved the product
   contract on 2026-11-30 and asked for a scope proposal derived from confirmed Viva
   data; `scope_proposal.mjs` does that deterministically and refuses to widen the
   scope. Missing inputs: the Viva master-services export and the approved station
   list. The proposal then goes to the owner; until then the policy builder cannot
   publish.
3. Exact current 5 825-node preimage and target graph; the package now refuses to
   verify without a `parity-receipt.json` whose `candidateSha256` equals the packaged
   graph, so the entitlement evidence cannot be skipped. #539 is pinned to
   `f8a6e1d4…`, which is absent locally. A bounded disk search found one 19 MB /
   5 831-node 147 flow (`/private/tmp/residency-147-rollout.*/dispatch-rc3/
   candidate.flow.json`, sha256 `112b6959…`) from the residency line. Its rule code was
   executed with `verify_graph_benefits.mjs`: the plan-rule set carries an explicit
   Boost rule and all three rule-bearing nodes (two booking writers and the price
   router) resolve РАбуста exactly like the ordinary РА product — same plan key, same
   first-free-event scopes, same ПРО money discount, no free ПРО visit. That is
   rule-level parity on a real generation, **not** the reviewed preimage and **not** a
   booking execution; it does not close this blocker. Until the exact graph is supplied the booking scenarios —
   game create/join, group training, tournament, free visit, surcharge, daily limit and
   ПРО — cannot be replayed on the real graph. **This is the mandatory open check that
   keeps the candidate at NO-GO.**
4. Working ЦУП publication adapter/instance; #157 is advisory-only, so the publisher
   contract is rehearsed only against the isolated stand.
5. Final graph SHA and updated #541/#542 parameters after composing #539 + #540 (+
   #533 if it lands); gateway bytes for the cancellation worker.
6. Viva card visibility / external sale and an approved real-payment scenario.
7. Provider-level direct purchase cannot be blocked by LK alone; all LK entries are
   single-owner, but a user with a valid Viva token can still call the provider
   directly. Stock Viva controls limit the exposure without LK changes: the product's
   "internal sale only" switch (`onlyInternalSale`/`internalSaleOnly`), hiding it from
   users (`showToUser=false`) and its catalog visibility. LK re-reads the card and
   refuses to offer a non-public product, so turning the Viva switch on also stops the
   LK offer; it does not revoke a token already held by a client. Sales stay closed
   until this residual risk is accepted or Viva restricts the product.

## 11. Hermes intake checklist

- [ ] Read this packet and `RA_BOOST_CHECKOUT.md`.
- [ ] Verify the PR head and CI on that exact head.
- [ ] Re-run `test:ra-boost-checkout` against a disposable MongoDB.
- [ ] Re-run `test:ra-boost-terms` and `test:ra-boost-commercial`.
- [ ] Re-run `test:ra-boost-stand` and `test:ra-boost-release` with node-red on PATH.
- [ ] Re-run `test:ra-boost-cup` against the isolated ЦУП stand.
- [ ] Obtain the approved scope file and the current preimage; rebuild terms and the
      final graph.
- [ ] Verify the final graph SHA and update #541/#542 parameters.
- [ ] Install disabled, verify status/HELD, then run the approved smoke.
- [ ] Reject if any hash check is bypassed or the cancellation service is started
      without separate authority.
