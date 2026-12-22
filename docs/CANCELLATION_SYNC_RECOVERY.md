# Cancellation and booking synchronization recovery

This candidate fixes cancelled daily-seat ownership, stale game projections,
organizer-transfer routing and cancellation verification. It does not apply a
production repair, issue a refund, migrate players or publish frontend bundles.

## Invariants

- A daily calendar seat and a returned subscription visit are separate facts.
  `SEAT_ONLY` jobs use the existing per-instance cancellation lock, GET-only
  provider effects, durable intent and a full-preimage operation CAS. They never
  invoke SERVICE, increment visitsLeft, or claim RETURN_VERIFIED.
- A bound seat requires an exact cancelled provider booking and a complete
  selected-instance snapshot with a real positive balance and no other same-day
  subscription use. A missing credit is retained as `creditRecoveryRequired`.
  Existing other-day bookings and payment/return receipts remain intact.
- A FAILED unbound refusal additionally requires a definite 4xx before accepted
  work, no provider/payment/managed markers, complete exercise absence evidence,
  and terminal fencing before guard takeover. Unknown writes remain held.
- Historical RELEASED monetary owners require exact transaction readback.
  Existing release reason, release date and recovery lineage are preserved.
  CONFIRMED money operations remain on the financial recovery path.
- Native SERVICE, repair and SEAT_ONLY jobs share the cancellation lock. Pending
  or unknown returns cannot be bypassed. DONE/DECLINED jobs never resurrect.
  The worker resumes `SEAT_INTENT` through the same state machine.

## Interfaces and source composition

`POST /lk/games/:gameId/cancellation/status` authenticates the current profile,
checks stored membership, reads the exact organizer booking plus every exercise
booking, and archives a stale local game only after all are cancelled. Local
membership mutation fences and snapshot CAS protect concurrent changes. Payment
history is retained; the endpoint never calls provider cancellation or refund.

The cabinet reconciles known-cancelled organizer games on refresh and on opening
cancellation without an active matching booking. Verification reads fresh complete
active/history pages; contradictory or incomplete evidence stays unverified. A
native return receipt remains bound to the exact booking and current session.
Unknown DELETE outcomes trigger readback, not automatic DELETE retries. An
original provider refusal is retained instead of replaced by a generic lag message.

Organizer transfer is installed by the existing source-driven handoff builder,
with majority+j authority writes and its concurrency fences. Replacement member
discovery trusts current stored membership and provider exercise identity, never
client-supplied booking IDs. Explicit provider consumption or exact LK operation
count replaces the former duration-based visit guess.

`scripts/prepare_cancellation_sync_recovery.mjs` composes only owned edits over
the pinned source snapshot. `cancellationSyncContractBudget.json` independently
limits changes to 20 existing nodes and 54 additions. `cancellationSyncSourceEdits.json`
preserves installed legacy lineage instead of importing unrelated maintained
managed/payment features. `cancellationSyncGatewayDeltas.json` permits exact
historical inversion without changing prior release hashes. Whole-source, anchor,
node-field or wire drift aborts composition.

The bundled worker's default whole-flow and gateway pins match this exact composed
candidate. It intentionally refuses the previous production generation; backend
and worker must be released together. Two authenticated active reads, credentials,
runtime identity and subsequent disk-byte/mtime guards are unchanged. A Node-RED
serialization difference requires a reviewed generation update, never a bypass.

## Deliberately held cases

- A manual replacement with no exact consumption count returns NEEDS_VISIT_COUNT.
- Newly discovered organizer-target SERVICE/CURRENCY/DEPOSIT returns require a
  versioned once-only refund capability; until that evidence exists they return
  NEEDS_PROVIDER_RETURN_PROOF before provider mutation. NONE is allowed only when
  the fresh provider options and selected action permit it; no refund fallback.
- Zero provider balance, other active same-day usage, managed ownership, partial
  lists, conflicting aliases and unknown financial/return dispatch stay held.
- Missing historical visits require separate exact reconciliation; freeing a
  calendar seat never mints credits. Customer reassignment is a separate operation.

## Validation and release prerequisites

The focused tests cover common-lock contention, immutable terminals, lost ACKs,
worker continuation, full-owner CAS, exact bindings, missing-credit preservation,
frontend pagination/conflicts and organizer authorization. The optional private
baseline tests compile the actual candidate router and exercise its guard recovery.
`cancellationSyncRuntime.test.mjs` additionally runs that single exact function in
an isolated Node-RED 4.0.9 with synthetic provider/database I/O, zero startup effects,
preserved unrelated node instance and inverse restoration. Production graphs,
credentials and customer records are not exported to Git or loaded into rehearsal.

Before a separately authorized release: obtain a fresh stable disk/active/editor
baseline, review any source drift rather than advancing pins blindly, rebuild the
exact graph contract and clean committed worker bundle, and validate compatible
backend/worker generation guards. Ship matching frontend/backend/worker versions
under the existing release runbook. Preserve backups and validate actual ACK,
runtime, worker, passive booking state and the required soak. No real booking,
cancellation, refund or data repair is part of these synthetic checks.
## Exhausted local booking attempts

The authenticated `cancel-free` action at `POST /lk/subscription-bookings` can
close an exhausted local `PREPARED` operation for the same customer and
subscription while it holds the existing subscription cancellation lock. The
recovery requires five reclaims and five attempts, an unchanged attempt for at
least 30 minutes, no dispatch or payment markers, and no daily guard for the
stale quote. The exact ledger row is marked `FAILED` with majority write
concern. The cancellation then re-reads the ledger and checks the requested
booking and visit balance with the existing Viva policy before sending any
cancellation. The stale operation stays outside seat-only recovery.

To build a private candidate from a fresh verified live-flow workspace:

```sh
node scripts/prepare_lk1_exhausted_prepared_cancel.mjs /absolute/private/live-workspace
```

This replaces only the embedded protocol in
`lk_subscription_booking_router_20260804` and writes
`exhausted-prepared-candidate.json` and `exhausted-prepared-contract.json` into the
private workspace. The worker bundle uses the same canonical protocol. A future
release needs a matching worker bundle with the new gateway binding. The
candidate command performs no import or restart.

## Immediate daily limit release for organizer cancellations

The LK1 game owner starts reconciliation inside `POST /lk/games/split/cleanup`
after a successful `cancel_game` archive. The authenticated organizer, booking,
exercise, tenant and exact stored operation must match. A failed write, dry run,
scheduler run or partial cancellation bypasses this path. The original cleanup
join receives one result even if the limit cannot be released. A disconnected
browser does not have to send another request to start the check.

For an eligible zero-money open game the existing SEAT_ONLY protocol checks
Viva using GET, takes the per-subscription lock and releases the exact owner
by full-document CAS. It leaves the guard in place for atomic takeover by the
next booking. The public `POST /lk/subscription-bookings` release action can
also run the check after its normal actor and history checks. Its RELEASED
response carries `details.seatOnly` and `visitReturnVerified: false`. Visit
returns remain separate.

Cleanup, explicit release and concurrent rebooking use one key per attempt.
Only an already declined usage or in-flight check advances to a new key on
a subsequent request, up to three attempts. Incomplete evidence, another
active use or a pending return keeps the reservation. Monitor
`GAME_SEAT_RELEASE_PENDING` and open SEAT_ONLY jobs. The scheduled reconciliation
remains available for missed callbacks and external cancellations.

### Offline verification and paired release

Run `node --test scripts/tests/gameSeatRelease.test.mjs`. Set `GAME_SEAT_SOURCE`
and `GAME_SEAT_SELECTOR` to the private verified flow and launcher selector for
the compiled-router, guard takeover, concurrency and profile checks.
`composeGameSeatRelease` in `scripts/patch_nodered_game_seat_release.mjs`
returns the full graph and exact contract. It appends one output each to
`organizer_handoff_20260913_cleanup_write_ack` and
`lk_subscription_booking_router_20260804`. Importing a single tab is unsupported.

Use `prepareGameSeatProfiles` in `scripts/lk1_unpaid_cancel_service/game_seat_147.mjs`
and build the matching worker from a clean commit with
`node scripts/lk1_unpaid_cancel_service/build_bundle.mjs ABSOLUTE_NEW_PRIVATE_DIR --game-seat-147`.
Keep the source, candidate, selector and inverse private. Follow the
[paired worker runbook](LK1_UNPAID_BOOKING_CANCELLATION.md) for a separately
authorized release. Stop on graph, selector, or worker drift, unfinished
cancellations or unconfirmed writes. Drain in-flight callbacks before any
switch. Restore the previous graph, selector and worker together only after
reconciling pending jobs. Never reverse completed releases or repeat a provider
cancellation as part of rollback.

## Zavidovo full-court reconciliation on 147

The cabinet checks up to four known cancellations on a refresh. A booking absent
from that player's loaded history may never reach the interactive route.
The LK1 operations team also runs a separate systemd timer for Zavidovo self-paid
games. No widget, Node-RED graph or unpaid-cancellation worker replacement is
needed. The opening cohort and subsequent schedule bookings from the last seven
days onward are queried for this studio only. The worker examines at most twelve
candidates per tick and rotates its local offset. The interval is five minutes
after a run completes. The next run can pick up late provider evidence.

Only an exact cancelled booking, a matching current exercise, a complete roster
without active replacements and terminal invoice evidence can archive a game.
A transferred paid slot also requires the original payment claim. Retain the
original slot and payment history. An expired or cancelled rejection with no
money evidence can close a pending draft. A paid game requires one completed
full refund. Ambiguous, discounted, partially refunded and unmatched cases are
left for review. The only write is a majority-journaled full-document CAS on
lk_games with a revision increment, CANCELLED, archived and the existing
cancellation proof extended with paymentOutcome. Never retry a lost write
inside a run. Re-read the full target and fail on a mismatch. Viva reads and
the local update are not one transaction.

Deploy an immutable release at /opt/lk1-zavidovo-sync/current using the merged
scripts/zavidovo_sync files, their imported libraries and src/utils/zavidovoBooking.ts.
Use the verified MongoDB driver from the installed LK1 worker and Node 22 with
type stripping. Keep the existing service binding digest and pin the SHA256 of
the reviewed games Mongo URI locally as ZAVIDOVO_MONGO_SHA256 in root-only
source.env. Obtain credentials only in memory. Validate the service and timer
with systemd-analyze, then run the default --shadow first. Under the same file
lock, --batch requires three reviewed document fingerprints and reports success
only for two full refunds and one expired rejection. Verify all three against
the protected preimage and run shadow again before enabling the timer. No
provider writes, notifications, payment confirmation or credit return are part
of reconciliation.

On binding drift, unknown writes, unexpected counts or conflicting evidence,
inspect the service exit and aggregate counts. Stop future runs with
`systemctl disable --now lk1-zavidovo-sync.timer` and let the active oneshot
finish. Check the saved preimage and current Viva state before any separately
authorized data correction. Disabling the timer does not revert past updates.
