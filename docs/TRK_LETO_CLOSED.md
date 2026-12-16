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

## Runtime follow-up

The launcher also checks the exact graph bytes. Prepare its additional admission
offline with prepare_trk_leto_launcher.mjs against both verified graphs and the
exact selector preimage. Check both profiles and refusal of a changed byte before
installing. The existing profile, retained environment and credentials must remain
unchanged. Hold both locks throughout forward recovery and observation.

The isolated trk_leto_feed.mjs process defaults to dry run. Its only write mode
is --apply, limited to revision 1 of the named closed corporate record. It reads
the next fourteen days of public schedule, filters exact Piter pairs, and claims
future posts transactionally. Refresh and explicit cancellation apply only to its
own unarchived posts. A missing schedule item never authorizes removal. Disable
the independent timer before deploying a shared rating worker that implements
corporate projections. No membership, rating, message or provider writes.
