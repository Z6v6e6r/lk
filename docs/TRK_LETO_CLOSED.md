# TRK Leto network subscription

## Opening procedure

Use the approved four-function contract from a freshly verified primary graph.
Preserve the previous launcher profile and both worker bindings for recovery.
Verify both authenticated flow reads against disk, the worker health, and the
dedicated storefront manifest before enabling external sale in Viva. Confirm
the unchanged network product and payment organization. Publish only the
corporate landing page, then check the guest checkout, invitation and schedule.
No test invoice or paid booking is part of this procedure.

The production storefront resolves the monthly offer only on the corporate
path. Viva may also surface a sellable product in its own feeds. The public
page and a community invitation are independent of eligibility. Benefits
require a matching paid transaction and sale receipt. Persist the transaction
identifier in the server quote for retries. Before a separate surcharge,
refresh account and transaction evidence and verify the original binding.
A failed check never authorizes another payment. On incident, close sales
first, retain outstanding orders for reconciliation and restore the matched
versions using the reviewed recovery procedure.

## Historical closed installation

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

## Historical launcher admission for the closed graph

The launcher also checks the exact graph bytes. Prepare its additional admission
offline with prepare_trk_leto_launcher.mjs against both verified graphs and the
exact selector preimage. Check both profiles and refusal of a changed byte before
installing. The existing profile, retained environment and credentials must remain
unchanged. Hold both locks throughout forward recovery and observation.

## Corporate schedule feed

The isolated trk_leto_feed.mjs process defaults to dry run. Its only write mode
is --apply, limited to revision 1 of the named closed corporate record. It reads
the next fourteen days of public schedule, filters exact Piter pairs, and claims
future posts transactionally. Refresh and explicit cancellation apply only to its
own unarchived posts. A missing schedule item never authorizes removal. Disable
the independent timer before deploying a shared rating worker that implements
corporate projections. No membership, rating, message or provider writes.

## Closed network checkout and receipt verification

This follow-up requires the closed verification graph with the #730 recovery update. Use a fresh private workspace,
the exact live graph and the current installed worker. Build only with the following
focused entry points. Never put the input files, receipts or runtime credentials in Git.

    TRK_LETO_SOURCE="$SOURCE" node --test scripts/tests/trkLetoPayment.test.mjs
    node scripts/prepare_trk_leto_paid.mjs "$SOURCE" "$NEW_DIRECTORY"
    node scripts/prepare_trk_leto_paid_launcher.mjs "$SELECTOR" "$SOURCE" "$NEW_DIRECTORY/candidate.flow.json" "$NEW_DIRECTORY/selector.next"
    node scripts/prepare_trk_leto_worker.mjs "$DETACHED_WORKER" "$MANIFEST_SHA" "$SOURCE" "$SHA" "$NEW_DIRECTORY/candidate.flow.json" "$COMMIT" "$NEW_WORKER"

The release changes four function bodies, connects the checkout's second output
to lk1_trk_leto_checkout_find and adds this read to the existing catch scope. The two booking routers and preview
router share a verifier with the isolated POST /lk/subscriptions/trk-leto/purchase
handler. The checkout is compiled with enabled set to false and returns 409
before any provider or database operation. The three benefit switches remain false.

The first-purchase contract authenticates the buyer, enforces network terms, requires
an externally available administrative SKU and checks the online default seller,
payment studio and till. Only after a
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

## Recovery and subsequent purchases

The same authenticated endpoint accepts status and resume with the exact amount
and an optional transaction UUID. Neither action can create a transaction. Status
never returns a bank link. Resume checks visibility and the seller again. Keep the
URL out of browser storage. Complete history for the buyer and product is required.
The transaction GET uses the accounting studio filter required by Viva. The write
continues to omit a studio. Reject incomplete pages, mismatched details and two
concurrent rights even when their payment IDs differ.

Replace an ORDER only by matching its old claim and order atomically. Require
confirmed unpaid card expiry, a paid EXPIRED right past its Moscow end date, or
a completed full refund of 680000 kopecks in both records. For previously paid
rights compare the original sale receipt again. A partial return, uncertain
receipt or contradictory evidence stops checkout. A DISPATCHING record may only
be linked to one new matching transaction inside its 30-second creation window.
No timeout releases a claim. Support must reconcile unresolved cases against
the original journal and provider history. Never delete the claim to retry.
A terminal status releases the matching browser attempt for a new explicit
confirmation. Rollback restores the prior graph, launcher, worker and storefront
without deleting purchase records. The prior graph stays closed.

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

## Historical Piter-only tournament 5550

For a paid Leto subscription the server-resolved tournament with direction 5550,
type 1013 and studio Piter receives a 50% discount against its Viva one-time tariff.
It never uses a visit, including the first event of the day. Do not add this shared
event to the Viva visit scope or to the exclusive corporate directions. Tournament
7610 keeps its visit rule. The Tilda schedule displays cards, while the LK tournament
form handles booking. A schedule entry alone cannot authorize a discount.

Use scripts/prepare_trk_leto_special.mjs with the verified live source, installed
selector and a new private output directory. Set TRK_LETO_SPECIAL_SOURCE and
TRK_LETO_SPECIAL_SELECTOR to those two input paths for scripts/tests/trkLetoSpecial.test.mjs.
Only the func fields of the three evaluators above change. Both HTTP routes, the
checkout and the booking gateway digest stay unchanged. Rebind the worker to the
new file digest and preserve the matching rollback pair before deployment.

## Network discounts

The LK team owns the policy for active, paid Дружба.Лето subscriptions with
visits remaining. The shared game (4588/1613) keeps the first free hour and a
30% discount on paid minutes. Corporate directions 7608–7610 and Resident Day
7291 keep their existing station, visit and eligibility rules.

Ordinary network tournaments and group training receive 50% off the verified
one-time Viva tariff without spending a visit. The exact direction/type list
is in networkDiscount in scripts/prepare_trk_leto_network.mjs. It includes
5550/1013 across stations. Check new pairs against the Viva catalog before
adding them. A type alone can include children’s activities and unrelated events.
The paid-instance, receipt, refund, lifecycle and station checks still apply.

Run scripts/prepare_trk_leto_network.mjs with the verified live flow, installed
launcher selector and an unused private directory. The outputs are
candidate.flow.json, contract.json and selector.next. This replaces the earlier
5550-only step on the pinned source. Only the three evaluator functions listed
above change for POST /lk/subscriptions/game-price-preview and
POST /lk/subscription-bookings. Run scripts/tests/trkLetoNetwork.test.mjs with
TRK_LETO_NETWORK_SOURCE and TRK_LETO_NETWORK_SELECTOR pointing to the two inputs.

Before any authorized release, rebind the verified installed cancellation bundle
with scripts/prepare_trk_leto_worker.mjs. Stop on source drift, any quote/booking
mismatch or an unhealthy guard. Keep the prior graph, selector and worker together
for guarded recovery. No provider catalog edit or visit migration is required.

## Питер Особый, direction 5550 and type 1013

This exception supersedes the discount-only rule above for this exact shared
tournament across stations. A paid Дружба.Лето instance with the extended Viva
scope and a free Moscow service day spends one visit with no payment. A visit
already spent or reserved that day gives 50% off the one-time tariff without
another visit. The active-booking cap alone does not unlock the discount.
A missing or invalid balance, missing daily snapshot, or an uncovered first
visit cannot authorize a booking. Other shared tournaments retain 50%.

For POST /lk/subscriptions/game-price-preview and /lk/subscription-bookings,
the preview router and both booking routers bind coverage from the selected
Viva subscription. Their three evaluators use the same pricing logic.
The booking target includes confirmed coverage in its fingerprint so a
changed entitlement stops dispatch. The primary gateway uses its existing
tournament abort protocol on a verified quote change. A pending result needs
reconciliation before retrying.

The storefront and lk1_trk_leto_checkout_router on POST
/lk/subscriptions/trk-leto/purchase accept either the exact existing product
or the exact extension. Deploy these checks before any separately approved
Viva edit. Add 5550 to directions 4588, 7291, 7608, 7610 and 1013 to types
839, 1613, 2349 together. Check both the product and issued instances.
Do not assume the provider updates old instances automatically. With the
old scope, the first visit is unavailable. Verify eligibility on an issued
instance before announcing availability.

Run scripts/prepare_trk_leto_piter_visit.mjs with the verified live flow,
launcher selector and unused private output directory. Review candidate.flow.json,
contract.json and selector.next. Only seven function bodies change. Rebind the
installed worker with scripts/prepare_trk_leto_worker.mjs. Run the trkLetoPiterVisit
and trkLetoPayment tests with TRK_LETO_PITER_SOURCE and TRK_LETO_PITER_SELECTOR
set to the original input paths. Recheck source hashes before release.
Retain the actual prior graph, launcher, worker and storefront for recovery.
The old storefront and purchase router require the original Viva scope.
Coordinate any provider recovery separately before restoring those versions.
Never replay a pending booking or modify existing visit records during recovery.

### One approved zero-cost issue

An optional private file passed last to both the Piter builder and worker
builder pins a single original issue. Without the file the graph stays
paid-only. Never commit that file, the generated flow, or client identifiers.
The digest binds the tenant, authenticated owner, instance, SKU, original
transaction and original validity interval in the order used by piterGrant.
Reconcile the same active subscription and transaction using Viva GETs.
Require the extended scope, a positive balance, NO_PAYMENT, the original
fully discounted SKU and no refunds. This grant only applies to the
server-resolved tournament pair 5550/1013. It cannot settle an invoice.
To withdraw it, rebuild the reviewed pair without the pin against the
matching original input and review the inverse against the current graph.
