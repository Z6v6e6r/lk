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

## Closed paid verification

This follow-up runs after the first closed installation. Use a fresh private workspace,
the exact live graph and the current installed worker. Build only with the following
focused entry points. Never put the input files, receipts or runtime credentials in Git.

    TRK_LETO_SOURCE="$SOURCE" node --test scripts/tests/trkLetoPayment.test.mjs
    node scripts/prepare_trk_leto_paid.mjs "$SOURCE" "$NEW_DIRECTORY"
    node scripts/prepare_trk_leto_paid_launcher.mjs "$SELECTOR" "$SOURCE" "$NEW_DIRECTORY/candidate.flow.json" "$NEW_DIRECTORY/selector.next"
    node scripts/prepare_trk_leto_worker.mjs "$DETACHED_WORKER" "$MANIFEST_SHA" "$SOURCE" "$SHA" "$NEW_DIRECTORY/candidate.flow.json" "$COMMIT" "$NEW_WORKER"

Only the two booking routers and the preview router change. No new endpoints,
startup hooks, writes or background scans. An authenticated identity triggers two
server reads. The complete first page of the actor's Viva subscriptions must prove a
unique active instance, then its transaction must prove the expected product, client,
network seller, amount, confirmed online card payment and matching completed fiscal
sale receipt. Pages above 200 or multiple candidate instances in preview fail closed.
No local paid marker, unauthenticated input or community role can satisfy the check.
Only transient identity fields are kept between reads. No receipt body goes into
the booking ledger. The transaction ID is part of the future booking fingerprint.

Sales and benefit activation are separate holds. The deployed verifier can read and
reject while closed. Keep letoBenefitsEnabled and saleEnabled false. The future
pre-write path repeats the reads and compares the binding. The prepared storefront
also rejects inconsistent invoices and does not announce issuance on browser state.
Its status-only return still needs a live account-bound confirmation before a fully
automatic success screen or retry can be enabled. Do not clear an ambiguous attempt.

Before opening, verify the approved merchant and checkout location, external
availability, first activation, the actual paid receipt and idempotent issuance, and
test a refund without reusing a stale right. A separate decision is required for
opening sales, changing Viva settings, publishing the page or executing transactions.
