# TRK Leto closed installation

The LK team owns the offer and policies. Audience is the corporate landing page.
Only the monthly product is bound. Keep Viva internal-only, the storefront sale disabled,
the community purchase field absent and booking disabled. Membership is independent
of a purchase. No landing page publication or user-visible event is part of this release.

The two booking routers and preview router deny the product before any legacy fallback.
Do not enable on an active flag or product label. The three evaluators require a future
server-verified paid binding. The closed routers never pass that proof. Releasing
benefits requires a separate reviewed payment binding, checks of the fiscal recipient,
idempotent provider confirmation, own directions and refusal of cross-partner claims.
The shared directions are 4588 and 7291. The landing schedule uses only 7608–7610
in the Piter studio. A tournament consumes one available daily visit.

## Offline rehearsal

Use an external private 147 workspace. Run the origin verifier and compare the disk
and authenticated active graph before preparing or applying the release.
Run the following checks with absolute paths and independently reviewed hashes.

    TRK_LETO_SOURCE="$SOURCE" TRK_LETO_SHA="$SHA" node --test scripts/tests/trkLeto.test.mjs
    node scripts/prepare_trk_leto.mjs "$SOURCE" "$SHA" "$NEW_DIRECTORY"
    node scripts/prepare_trk_leto_worker.mjs "$DETACHED_WORKER" "$MANIFEST_SHA" "$SOURCE" "$SHA" "$NEW_DIRECTORY/candidate.json" "$COMMIT" "$NEW_WORKER"

The source is input/source.flow.json. No raw export goes into Git. The exact graph
contract covers func and initialize of lk_subscription_booking_router_20260804
and 6cffa6278ef875e4, plus func of lk_subscription_price_preview_20260908_router,
lk_subscription_managed_policy_20260820, 34e66e06d53503bb and
lk_subscription_price_preview_20260908_evaluate. Existing POST /lk/subscription-bookings
and /lk/subscriptions/game-price-preview retain their wires and response contracts.
No new route or payment dispatch is introduced.

Verify the installed worker manifest and its 14 files before detaching the payload
without node_modules. Only both digest constants in the guard and manifest provenance
change. Recheck all prior hashes and worker idleness before the paired transition.
Use the reviewed deploy tool with candidate.flow.json and contract.json, observe
its lock and lease, verify both active-flow reads, the runtime, guard, worker status and
public bundles. Stop on any drift, payment availability or unexpected dispatch.
Recovery requires the matching retained graph and worker together under the same
reviewed procedure. Never restore an unrelated graph, issue refunds or delete rights.

## Closed Piter checkout and receipt verification

This follow-up requires the closed verification graph installed from 7967048b2. Use a fresh private workspace,
the exact live graph and the current installed worker. Build only with the following
focused entry points. Never put the input files, receipts or runtime credentials in Git.

    TRK_LETO_SOURCE="$SOURCE" node --test scripts/tests/trkLetoPayment.test.mjs
    node scripts/prepare_trk_leto_paid.mjs "$SOURCE" "$NEW_DIRECTORY"
    node scripts/prepare_trk_leto_paid_launcher.mjs "$SELECTOR" "$SOURCE" "$NEW_DIRECTORY/candidate.flow.json" "$NEW_DIRECTORY/selector.next"
    node scripts/prepare_trk_leto_worker.mjs "$DETACHED_WORKER" "$MANIFEST_SHA" "$SOURCE" "$SHA" "$NEW_DIRECTORY/candidate.flow.json" "$COMMIT" "$NEW_WORKER"

Only the two booking routers and preview router change on existing tabs. The dedicated
POST and OPTIONS /lk/subscriptions/trk-leto/purchase route lives on an isolated tab.
Its ten new nodes use the existing HTTP and Mongo settings. The checkout function
is compiled with enabled set to false. It returns 409 before any provider or database
operation. The separate benefit switches in all three routers also remain false.
The original network default and shared station configuration stay untouched.

The staged purchase contract authenticates the buyer, enforces the monthly network
terms, requires an externally available administrative SKU, checks the Piter studio
and organization, and rejects existing rights or orders. The first-purchase claim in
lk_trk_leto_checkout_ops must be durable before a single admin WIDGET create with
the Piter studio. There is no SMS or default seller fallback. An independent order
GET must match the merchant, payment studio, account, product, amount, card and
live URL before redirect. No automatic replay or deletion on an uncertain outcome.
Keep the SKU hidden while validating provider behavior. The proposed return path
/trk-leto needs to match the eventual published page.

The routers require a complete first page of at most 200 subscriptions for the
authenticated account and a unique instance. Confirm the linked order and a single
matching fiscal sale receipt. Require Piter as transaction seller and explicit
receipt issuer, including fiscal identifiers. A bank receipt reporting done without
these fields fails verification. Never infer the issuer from the studio alone.
Proof expires after 20 seconds and is rechecked on the future pre-write path.
Do not store raw receipt data or pass a browser payment flag as proof.

Before opening, prove that Viva accepts this exact network product through the Piter
studio and that the bank provides independently verifiable fiscal data. Verify the
externally available product scope, first activation, one issuance, pending and
expired orders, repeat purchase and refund handling. Obtain separate authority for
real transactions, Viva changes, activation and page publication. Neither the browser
nor the return URL proves issuance. Keep ambiguous attempts pending.

## Primary ingress

The exact location in scripts/nginx/lk-trk-leto-purchase-location.conf precedes
the static /lk/ fallback on padlhub.su. It depends on the existing checkout CORS
maps and rate limit zone. Only POST and OPTIONS are exposed. Keep the prior
configuration outside the sites-enabled glob. Verify nginx -t, a graceful reload,
204 for trusted preflight, 403 for foreign preflight and 409 with
providerAttempted false on the closed route. The reserve host stays unchanged.
