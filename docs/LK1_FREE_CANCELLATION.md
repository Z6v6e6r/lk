# LK1 native free-visit cancellation

`POST /lk/subscription-bookings?action` accepts body `{ action: "cancel-free", bookingId }`
and an idempotency key in the existing operationId query/header. The existing profile GET
binds the actor; the request cannot supply a subscription, refund proof or client identity.
Only a proven other payment contour returns `NOT_MANAGED`, permitting legacy cancellation.
Unknown ownership, provider errors and native cancellation failures never authorize fallback.

The native path covers a server-owned zero-money LK1 operation with exactly one visit.
The server reads cancellation options and the exact subscription consumption baseline,
queues an immutable explicit-request job, takes a per-subscription CAS lock, and excludes
other pending visit writes before one durable `CANCEL_INTENT` winner may dispatch SERVICE.
Accepted background work requires a majority+j durable readback barrier. An unknown dispatch
outcome is reconciled by GET; neither another cancellation nor a direct balance write is issued.
A declined request is terminal. A later explicit request uses a fresh request ID.

The provider currently supplies no native refund receipt ID. Return verification therefore
requires conservation: the exact cancelled booking disappears from consumption, visitsLeft
increases by exactly one, visitsTotal is unchanged, and every other consumption binding is
unchanged. Incomplete pagination, unrelated balance/consumption changes, money, CUP operations
and uncertain evidence keep the reservation. Full frozen-operation CAS adds the return proof
and marks the operation RELEASED without rewriting its original decision or deleting a guard.
A fresh daily-guard takeover and same-event successor require that proof and re-run normal
instance, target, pricing and allowance validation. NONE cancellation cannot mint a return.

The inline Node-RED adapter and background worker execute the same pure protocol. The worker
processes only explicit pending jobs, independent of the unpaid cohort cutoff, within its
existing bounded cycle. Schema-1 unpaid cursors retain their positions. Session-bound client
polling reports success only after RELEASED, and accepted timeouts explain background recovery.

## Source and release boundaries

`scripts/patch_live_lk1_free_cancellation.mjs` applies exact deltas to the live prepare,
router and finalizer functions, with no graph/wire additions. Frozen historical canonical
prepare/router files remain unchanged; `lk1FreeCancellationSourceDeltas.json` carries reviewed
anchors. Historical patchers explicitly restore their generation's original source.
Fresh live origin and exact graph contract verification remain required for publication.
The worker's flow/gateway pins must match the candidate as a pair.

Before paired deployment, audit unpaid INTENT/REVIEW and native free job
QUEUED/CANCEL_INTENT/RETURN_PENDING; do not stop over unresolved provider work. Preserve
cohort, cursor, service-token custody and permanent flow-read authorization. Hold the shared
reviewed-flow lock through stop, flow publication, runtime verification and worker rebind.
Use apply `--failure-recovery retain-candidate` so a restart/publication failure retains compatible source and a non-expiring applying lease instead of automatically restoring old source. Verify the effective systemd unit and new bundle unit agree before starting.
Once a new native intent can exist, an old worker/flow rollback is unsafe: retain the compatible
GET reconciliation path and resolve pending work before considering rollback. Frontend
publication preserves every installed artifact lineage and checks public hashes separately.

Validation includes fixture provider faults and real compiled Node-RED functions. This is
separate from a production SERVICE mutation canary; synthetic tests must not create or cancel
an actual customer's booking. A production cancellation is complete only with the provider
readback and the persisted return proof, not merely an HTTP success or green build.

## Self-service recovery for ECP 116

The LK1 booking team owns this path for players cancelling a native free
training or tournament booking. Only an explicit cancel-free request or its
existing queued job can initiate SERVICE. The following cases have separate
evidence requirements.

- A previous Moscow day's local tournament PREPARED can be sealed as FAILED
  with LK1_PAST_TOURNAMENT_NOT_DISPATCHED when its exact local-only shape,
  age, owner, product, visit and daily guard match. This covers expired initial
  leases and quote-only reclaims. A majority+j full-document compare-and-set
  must win before the ledger is read again. It cannot release the old day,
  settle CUP admission, cancel a manual booking or grant a replacement visit.
  A concurrent admission, unknown field or other uncertain write blocks it.
- A legacy FAILED token check before dispatch has an exact local failure
  shape. The gateway wrote upstreamAttemptedAt at preaccept. Provider 503
  responses after sending stay pending. Only the former may be ignored on
  another day, without modifying that failure.
- For an ACTIVE BY_VISITS subscription with more debits than listed bookings,
  require two matching single-page reads before intent. Verify every visible
  booking's payment type, ownership and exercise binding. Persist the existing
  difference as gap. Verify the same gap afterwards, plus all normal checks
  including exactly one returned visit and unchanged unrelated bindings.
  Never restore historical debits. Auto-cancellation and legacy snapshot
  readers still require an exact balance.

The source-driven composer scripts/prepare_lk1_exhausted_prepared_cancel.mjs
checks the matching protocol, router hash and output count for each supported
preimage. Only the func field of lk_subscription_booking_router_20260804 on
POST /lk/subscription-bookings changes. Keep exhausted-prepared-candidate.json
and exhausted-prepared-contract.json in a verified private workspace. No
tracked flow export is required. The paired worker must use the same protocol.
Run scripts/tests/lk1FreeCancellation.test.mjs and the runtime suite with
LK1_EXHAUSTED_PREPARED_LIVE_SOURCE pointing to the verified preimage.

Monitor DECLINED reasons, aged QUEUED and CANCEL_INTENT jobs, local attempt
closures and return proof mismatches. Stop rollout on graph or worker drift,
a second dispatch, a changed unrelated consumption or missing return proof.
Keep pending intents on read-only reconciliation. Never replay a declined
request or use an older worker to resolve an in-flight gap proof.

## Cancellation with older operations on the same subscription

The LK1 booking owner handles an explicit `cancel-free` on
`POST /lk/subscription-bookings` for one zero-money visit. Only the requested
booking can be cancelled. Previous declines stay terminal.

* A local service-token failure before dispatch may include an exact
  schema-1 tournament admission. Require PRE_DISPATCH and the same request,
  actor, event and subscription. No other provider failure gains this exception.
* A different day's PENDING_CONFIRMATION may already represent a consumed
  visit. Require one aged acceptance with an unambiguous upstream booking ID.
  The supported shapes are an admitted tournament past its confirmation
  window and a historical attended legacy game without a transaction intent,
  checkout or visit job. Leave the other operation and its guard unchanged.
* Under the existing subscription lock, read the complete active subscription
  twice. Require matching visit bindings, active flags, dates and balance.
  Recheck the local ledger before the existing CANCEL_INTENT compare-and-set.
  A competing write, missing evidence or conflicting identity stops dispatch.
  After dispatch, including worker recovery, require one additional visit,
  the target gone and unchanged other visits including time and attendance.
  If uncertain, reconcile by reading only. Never infer a refund from a seat release.

For the 11-output router use the verified private workspace with
`scripts/prepare_lk1_exhausted_prepared_cancel.mjs`. Its candidate and contract
change only `func` of `lk_subscription_booking_router_20260804`. Build the paired
worker from a clean checkout with `build_bundle.mjs <new-private-output> --visit-cancel-147`
under `scripts/lk1_unpaid_cancel_service/`. Compare the compact disk and router
hashes against the worker pins. The frozen deployed_147 protocol preserves
prior bundle profiles. Stop the old worker before switching the graph under
the reviewed release lock. Start the paired worker only after proving the new
graph on disk and in the active runtime. On drift hold dispatch, preserve
pending return evidence and use the compatible read-only recovery path.
