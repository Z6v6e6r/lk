# Subscription game-create timeout recovery

Owner: LK Games frontend and the split-create Node-RED graph. Audience: players
creating a game with a subscription. The UI keeps a visible preparation/creation
status, then checks an ambiguous result without submitting CREATE again.

## Contract and lifecycle

`GET /lk/games/split/create-result?operationId=lk-split-create-…` accepts the normal
Viva bearer. The query contains only the opaque operation ID. The reader:

1. Resolves the actor through Viva profile GET.
2. Reads the exact tenant/actor/operation key with majority read concern.
3. Validates the stored CREATE fingerprint, subscription, court, time, duration,
   decision, original receipt and any paid checkout.
4. GETs the live exercise and complete bounded exercise-bookings pages. Cancelled,
   contradictory, foreign or incomplete evidence cannot become success.
5. Re-reads the same confirmed operation with majority concern and checks the
   version/quote/receipt before returning the whitelisted result.

This graph has only HTTP GET, Mongo find and response effects. Missing operations
never enter fresh validation, reclaim, booking, cancellation, payment or visit
adjustment. A missing cached service token is an unknown result; this reader does
not refresh credentials or execute a provider write. Requests have an 8-second
server budget and bounded pagination. The existing CORS layer handles preflight.

The browser sends the initial CREATE once. A transport error, timeout, explicit
pending result or malformed success enters bounded GET recovery. The response must
match the original operation, selected subscription, station, court and time.
Authentication changes or owner cancellation discard a late response. Closing the
overlay or changing its selection aborts the owner, including after LK persistence
has begun, before further publication/navigation.

The browser retains opaque operation/ref pairs under
`lk_split_create_attempt_refs_v1:<operationId>` until the LK card is saved or a definitive
pre-create refusal is returned. Re-checks use the original reference. A storage
write failure disables later synchronization so stale storage cannot erase an
in-memory ambiguous attempt. If storage is completely unavailable, the guard is
limited to the active page. Corrupt/oversized journals fail closed. The active-page
64-entry bound does not evict unresolved attempts. Separate keys avoid overwriting
another tab's unrelated pending attempt. The server-owned stored receipt supplies
the canonical reference when tabs used different local references.

After confirmation the existing LK upsert is resumed with the original reference,
title and participant comment. A failed card save retains the attempt; its next
check does not create another Viva event. Unresolved recovery shows a neutral
status and a check action, rather than a subscription refusal.

## Price, reference and deadline compatibility

The normal legacy free response omits operationId. Its normalized create result
retains the known request ID so LK persistence can close the correct journal row.
The nominal participant share comes from the fingerprint-validated stored target
tariff (`target.basePriceMinor`), separately from the organizer's `finalPriceMinor`.
An organizer's zero entitlement price never makes the other participant shares zero.

A new top-level `createReceipt` is added only to the existing LK1 PREPARED record
when both the managed action and split context are CREATE. It contains version,
original paymentRef, payment deadline and assembly deadline; no credentials,
profile or redirects. The existing entitlement fingerprint is unchanged. JOIN,
training, tournaments and ordinary HTTP booking do not receive this receipt.

Legacy confirmed free rows without a receipt can be read with an explicit legacy
reference marker; the client uses its original retained ref after validating all
other binding fields. Their payment deadline remains null. The assembly deadline
is the original target start minus 24 hours. Legacy paid rows lacking a canonical
receipt remain unknown: no new payment window or checkout is invented.

For older daily and per-event operation keys, the reader derives indexed keys
from the authenticated player's complete Viva booking list. It accepts a
single active first seat on the exact exercise only after checking owner,
subscription, court, time and explicit zero paid, due and surcharge amounts.
The legacy CREATE gateway records the original reference in the operation at
insert and reclaim. Only an internal initial CREATE with a newly owned exercise
can mint this receipt. JOIN, slot reuse and direct booking cannot mint it.

An older row written before the receipt was introduced can reopen a matching
private card. If the card is missing, it still requires support. An unproved
historical row cannot establish that its first participant was the organizer.

Recovery with an original receipt can write one private LK card. It suppresses
community publication, uses the verified single-service ordinary court quote
and leaves the original booking and subscription consumption untouched. Unknown,
multi-service or promo prices require resolution before a card can be saved.
The browser checks both original aliases for conflicting rows. Archived matches
count as conflicts without returning archived details. A lost card-write response
is resolved by reading the card back with the original reference.

## Timing diagnostics

The incident's historic logs did not contain per-stage CREATE timing. Current
read-only pricing measurements cannot establish the slow step of that old request.

Four existing live functions are wrapped with optional no-throw timing: split
prepare, split router, subscription router and subscription finalizer. Each uses
an explicit built-in crypto library. `SPLIT_CREATE_STAGE_TIMING_V1` records a fresh
server trace, allowlisted stage, duration, total duration and server timestamp.
No request URL, actor, subscription, payment reference, target, payload or token is
logged by this diagnostic. The paired stage boundaries distinguish pricing,
profile, subscriptions, active/history pages, Mongo claims and provider creation.
No production inject or synthetic booking is needed to collect the next natural
request after a separately authorized release.

## Offline preparation and activation boundary

Run `scripts/prepare_split_create_result.mjs <external source.flow.json> <new external output>`
against a verified live-source snapshot. Raw flow, candidate and exact-graph
contract stay outside Git in private directories. The source SHA and provenance
are checked; recorded timestamps are never refreshed. The composer preserves all
existing graph identity, order and wiring, changes four function bodies/library
bindings, and appends the six-node GET reader. Receipt insertion uses guarded source anchors. No stale canonical flow is substituted for live code.

For an installed reader, pass `--update-reader <reader SHA256> <booking router
SHA256> [canonical writer SHA256]` after the two paths. The optional writer pin
enables new legacy card publication only when the graph uses the authenticated
Viva-identity writer, revision and persistence readback, and the exact list
reports physical matches. With verified exact lookup and no writer pin, legacy recovery
can reopen an existing private card. Without exact lookup, recovery stays pending. The reader and the writer
must be qualified together on the fresh candidate graph.

Preparation is offline, not permission to apply. Before activation, obtain a fresh
live preimage and active-runtime readback, confirm the reviewed delta, editor state,
existing deployment lock/lease and the dependent cancellation-worker generation
pins. Coordinate the worker's existing re-attestation procedure; never weaken its
drift guard. Use the existing reviewed-flow mechanism and separately authorized
deployment procedure. Apply/verify the backend before publishing the frontend.
An older backend yields pending/unknown; the client never falls back to POST.

Stop signals are wrong binding, changed source, unexpected effects, broken CORS,
worker drift, malformed receipt, incorrect tariff/deadline or stale-owner completion.
Stop by retaining the previous published artifacts and not applying the candidate;
after an authorized release use its exact guarded inverse, not manual production
edits. This source change grants no merge, deployment, restart, worker, booking,
payment or data-repair authority.

## Verification

- `splitCreateResult.test.mjs`: identities, quote/receipt/checkout, live readback,
  cancellation/release fence, unknown results, redaction and exact composition.
- `splitCreateRecovery.test.ts`: one original POST, GET-only recovery, preserved
  refs/reload/quota behavior, strict results, bounded reads and session/abort guards.
- `gameCreateButtonPreparation.test.mjs`: real extracted callbacks, busy/pending
  UI, title/comment/tariff preservation, one LK upsert and stale-owner suppression.
- `splitCreateResultRuntime.test.mjs`: Node-RED 4.0.9, real HTTP nodes with a
  fixture-only loopback rewrite, synthetic majority-find adapter, CORS, injected
  crypto, scoped transport catch, action-specific receipt and inverse restoration.
  It never starts a copied production graph or contacts real Viva/Mongo.

Production authenticated GET, physical-device acceptance and the next natural
timing trace require the separately authorized activation; local/CI evidence does
not claim those observations.
