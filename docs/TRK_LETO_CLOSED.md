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

## Closed network checkout and receipt verification

This follow-up requires the closed verification graph with the #730 recovery update. Use a fresh private workspace,
the exact live graph and the current installed worker. Build only with the following
focused entry points. Never put the input files, receipts or runtime credentials in Git.

    TRK_LETO_SOURCE="$SOURCE" node --test scripts/tests/trkLetoPayment.test.mjs
    node scripts/prepare_trk_leto_paid.mjs "$SOURCE" "$NEW_DIRECTORY"
    node scripts/prepare_trk_leto_paid_launcher.mjs "$SELECTOR" "$SOURCE" "$NEW_DIRECTORY/candidate.flow.json" "$NEW_DIRECTORY/selector.next"
    node scripts/prepare_trk_leto_worker.mjs "$DETACHED_WORKER" "$MANIFEST_SHA" "$SOURCE" "$SHA" "$NEW_DIRECTORY/candidate.flow.json" "$COMMIT" "$NEW_WORKER"

Only four existing function bodies change. The two booking routers and preview
router share a verifier with the isolated POST /lk/subscriptions/trk-leto/purchase
handler. The checkout is compiled with enabled set to false and returns 409
before any provider or database operation. The three benefit switches remain false.

The first-purchase contract authenticates the buyer, enforces network terms, requires
an externally available administrative SKU and checks the online default seller,
payment studio and till. Existing orders or rights block a new attempt. Only after a
durable claim in lk_trk_leto_checkout_ops may a single end-user WIDGET request run
with the buyer's bearer token. No studio or organization override, SMS or admin create
fallback. Before redirecting to the bank, an independent admin GET must confirm
ООО «СПОРТ ПЛЮС», «Тестовая станция 2», buyer, product, amount, card and URL.
The Piter venue remains the corporate event location. Other products and Viva
settings are unchanged.

Require a complete first page of at most 200 subscriptions for the authenticated
account, one active instance, the matching PAID order, confirmed online card,
no refunds and one matching SUBSCRIPTION_SELL receipt with status done and the
full amount. The seller and payment studio on the transaction are mandatory.
The accepted exception permits missing issuer and fiscal identifiers on the receipt.
Missing issuer data means the seller is inferred from the linked transaction.
Reject explicit conflicts and malformed fiscal values. Compare available fiscal
fields across reads, then discard them. Proof expires after 20 seconds.
Never use a browser payment flag as proof.

Before opening, confirm the eventual /trk-leto return path, visibility of the
offer, first activation, one issuance, pending and expired orders, repeat purchase
and refund handling. Do not retry an uncertain create. Obtain separate authority
for real transactions, Viva changes, activation and page publication.

## Primary ingress

The exact location in scripts/nginx/lk-trk-leto-purchase-location.conf precedes
the static /lk/ fallback on padlhub.su. It depends on the existing checkout CORS
maps and rate limit zone. Only POST and OPTIONS are exposed. Keep the prior
configuration outside the sites-enabled glob. Verify nginx -t, a graceful reload,
204 for trusted preflight, 403 for foreign preflight and 409 with
providerAttempted false on the closed route. The reserve host stays unchanged.
