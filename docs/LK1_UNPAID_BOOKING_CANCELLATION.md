# LK1 unpaid event booking cancellation

## Scope

The worker handles **new** LK1 group-training and tournament bookings with a durable
SMS checkout, positive amount, `subscriptionVisitCount=0`, and an `ON_PLACE` Viva
carrier. `ON_PLACE` alone is not an unpaid-payment signal. Open games already have
the split lifecycle. Events that consumed one subscription visit need a separate
return-of-visit design and are excluded.

The worker checks the exact operation, checkout, transaction intent, amount, owner,
exercise, and booking. Viva does not always echo the owner and booking in its
transaction GET; the stored intent and exact transaction ID bind those fields,
and any aliases Viva does return must match. Viva's fresh transaction must be exactly `UNPAID`, have a
valid zoned `paymentDueDate` at least 60 seconds in the past, plus a valid
`createDate` at least 26 minutes in the past, and contain no paid
or refund evidence. Unknown, partial, `WAITING`, and `PAID` statuses never cancel.
The event must not have started when a new cancellation is claimed.

Viva also represents a closed unpaid attempt as card `REJECTED` with the exact
`declineOutcome` `CANCELLED` or `EXPIRED` in that same card envelope. These terminal
shapes retain every transaction, amount, deadline and no-payment/no-refund check.
An unqualified rejection, unknown outcome or processing/paid alias still blocks
cancellation. The November 11 recovery rebinds the worker to the reviewed capacity
generation; it does not activate a historical backlog by moving the service cutoff.

Viva Admin can return a timezone-free `cancellationDate`. The booking classifier
accepts its strict calendar/time syntax only as corroboration of explicit
`isCancelled=true`; contradictory active aliases still block release. It does
not infer a timezone or relax transaction deadlines.

## Operation and recovery

`scripts/run_lk1_unpaid_booking_cancellation.mjs` is a long-running 120-second
scanner. It requires `--run`, a tenant, a fresh explicit RFC 3339 cohort cutoff,
`LK1_UNPAID_CANCEL_MONGO_URI`, and exactly one Viva credential source: a protected
bearer token file, a protected service-credential JSON file, or the existing
`VIVA_SERVICE_*` environment. The service-credential path obtains and refreshes
its bearer token; its local cache is capped at 15 minutes even when Viva reports
a longer token lifetime. `LK1_UNPAID_CANCEL_DB` defaults to `games`. `--once`
processes one bounded cycle of at most 100 rows. The code never starts during a build
or import.

The production launcher `scripts/launch_lk1_unpaid_booking_cancellation.mjs`
uses no additional file containing Viva credentials. At startup it reads the
existing Node-RED PM2 environment and the exact Mongo client config in the
live flow **in memory**, checks that Node-RED is online, and passes them to the
worker. In `ENFORCE_NEW` the worker pins the reviewed full-flow SHA, exact
gateway function, Node-RED PM2 process identity, and a protected SHA-256 of
the existing Viva service binding. At startup, authenticated read-only Admin
`GET /flows` responses must match the pinned disk flow and revision before and
after an empty request without Bearer to the direct Node-RED route. That route
must return `401 SUBSCRIPTION_BOOKING_AUTH_REQUIRED` before any Viva or Mongo
step. Stable PM2 snapshots bracket all three requests. The
worker rechecks its pins at every candidate, after provider awaits, and
immediately before each Viva cancellation request. Changed flow, binding, or
route stops with exit 78. A PM2 restart or temporary unavailability stops the
current attempt with exit 75; a fresh worker verifies the same pins before
processing. The systemd rate limit bounds rapid retries. Its
[systemd unit](../scripts/lk1_unpaid_cancel_service/lk1-unpaid-cancel.service)
defaults to `OFF`; `/etc/padlhub/lk1-unpaid-cancel.env` is for nonsecret mode,
tenant, cutoff, and binding digest only. A service-credential password rotation
requires a reviewed binding digest update and worker restart.

Each 120-second scan reserves at most 20 of its 100 rows for outstanding
`INTENT`, at most 20 for `FREE`, then scans unclaimed operations with the
remaining capacity. The three cursor positions are fsynced in the root-only
systemd state directory. A worker
restart resumes those positions; a new tenant or cutoff stops until outstanding
`INTENT` is reconciled and the cursor state is deliberately replaced. An
interrupted page can be revisited because the durable operation state prevents
a second provider PUT.

On Linux, `SHADOW` and `ENFORCE_NEW` take a nonblocking exclusive
`/usr/bin/flock` on `scan-worker.lock` in the protected cursor directory before
opening the cursor. This includes direct `--run` and `--once` invocations.
Systemd invocations require the cursor to be inside their `STATE_DIRECTORY`.
A competing or unavailable lock stops with exit 78. The process holds the
same lock inode while it works and closes it after Mongo shutdown. During an
abrupt exit the kernel closes the descriptor. Keep the lock inode in place
across service versions and leave it out of release artifacts. Correlate lock
ownership with the recorded PID, systemd invocation and actual process exit.
This protects one shared local state directory on one host. A first switch
from an older build needs witnessed exit of all old writers before start.
Use the latest cursor and unresolved operations for any subsequent rollback.

Modes:

| Mode | Effect |
| --- | --- |
| `OFF` (default) | No Mongo or Viva connection. |
| `SHADOW` | Fresh provider readbacks and redacted candidate results; no writes. |
| `ENFORCE_NEW` | Cancel only operations created at or after the cutoff. |

Before a Viva write, a majority-journaled Mongo compare-and-swap stores
`lk1.unpaidCancellation.phase=INTENT`. The worker rechecks the transaction and
booking, probes `cancellationOnly.available`, and sends one client-scoped Viva
`PUT /bookings/{bookingId}/cancel` with `refundMethod=NONE` and
`cancelExercise=false`. It releases the LK1 claim only after exact canceled
booking readback and a final exact `UNPAID` transaction readback. A 2xx or 404
response to the cancel request is never cancellation proof.

If the process stops after Viva accepts cancellation, the next pass finds the
durable `INTENT` and checks its persisted booking and transaction IDs before
reading Viva. After confirming the exact canceled booking it reads the same
transaction again before attempting to release the claim. A missing or
changed original binding leaves the operation pending for investigation.
If the booking remains active after an ambiguous attempt,
the intent moves to `REVIEW` and the worker does **not** send another cancel.
SIGTERM prevents a new cancellation request before the provider PUT starts;
an already in-flight request may still complete. Declare the worker stopped
only after process exit, then reconcile any `INTENT` against Viva and Mongo.
Provider/read failures leave `INTENT` for a later read-only reconciliation. The
LK1 ingress will not replay a stored payment link once an intent exists. A
cancelled operation cannot be retried with the same deterministic operation ID.
The current widget derives that ID from client, subscription and exercise, so it
cannot initiate a second booking for the same exercise after automatic cancellation.
That rebooking journey needs a separate safe successor-operation contract.

Logs contain a short SHA-256 operation label and state/reason only. Inspect
`REVIEW`, `PRECHECK_REQUIRED`, and `RETRY_STORE` before enabling or widening a
cohort. The Mongo operation is the durable audit record; do not log checkout
URLs, phone numbers, bearer tokens, or raw provider responses.

## Release and activation

The repository source alone is not a deployed service. The gateway guard also
requires a separate reviewed-flow release: pull a fresh private 147 workspace,
run `scripts/patch_live_lk1_unpaid_cancel_guard.mjs`, prepare a function-only
reviewed-flow contract, and use the guarded 147 deploy helper with backup,
lease, PM2 restart and exact live readback. The patcher pins the live full-flow
and gateway preimages; any drift requires a new review. Do not use quarantined
wide modular regeneration or an older LK1 hotfix wrapper.

To reproduce the 147 worker from a clean, pushed commit, run
`node scripts/lk1_unpaid_cancel_service/build_bundle.mjs ABSOLUTE_NEW_PRIVATE_DIR --deployed-147`.
This profile verifies all 14 payload hashes against the installed release
`114c6dd0ea88106a048222329e40153be510876e` before writing any files. The new
manifest records the actual checkout commit. Treat payload drift as a review
requirement. Keep the 147 guard pins and cancellation module together.

For the delayed legacy group confirmation release, use
`node scripts/lk1_unpaid_cancel_service/build_bundle.mjs ABSOLUTE_NEW_PRIVATE_DIR --group-training-147`.
It verifies the complete installed baseline first and changes only the two pins in
`lib/lk1LiveGatewayGuard.mjs`. Keep `--deployed-147` for the preceding graph.
Do not reuse a release directory for different profiles.

Use `prepareGroupTrainingProfiles` in `scripts/lk1_unpaid_cancel_service/group_training_147.mjs`
with the private launcher bytes and the output of `composeGroupTrainingReadback`.
It checks the native four-space disk serialization and router digest. Both launcher
variants preserve the current graph using an explicit comparison. Only the forward
variant also accepts the new graph. The original selector has a misplaced comma.
Use the corrected rollback variant with the original worker and graph.
Keep the selector and flow artifacts outside Git. Set `LK_GROUP_TRAINING_SELECTOR`
and `LK_GROUP_TRAINING_READBACK_FLOW` to those private input paths to run
`node --test scripts/tests/groupTrainingRelease.test.mjs`.

### Locked 147 build for the reviewed December 28 graph

Run `node scripts/lk1_unpaid_cancel_service/build_bundle.mjs ABSOLUTE_NEW_PRIVATE_DIR --locked-147`
from a clean checkout. This standalone profile keeps the installed 147 payment classifier,
pins the reviewed graph and router together, and uses the scanner lock from main.
The worker owns `scan-worker.lock` in the private systemd state directory through MongoDB
disconnects and shutdown. A competing scan in that directory exits 78 before database access.
Keep the same state directory across versions. A previous worker without flock can still
overlap, so confirm it has exited and retain the original bundle and cursor for rollback.

A seat-only job whose daily claim was reconciled before booking reports
`LK1_SEAT_RECONCILED_WITHOUT_BOOKING` on each recovery scan. The cursor advances.
This leaves the subscription lock and queued job pending manual review. Check the
provider visit history before any separate decision. Never infer a refund from a claim release.

The final transaction check precedes dispatch. If the original payment changes after
that read, post-cancellation reconciliation may still require review. Check alternative
payments by booking ID before activation. A changed graph requires a new reviewed pair.

The default build and direct source runner retain the separate Orbit logic
and its original guard pins. The 147 snapshot excludes one-visit debits
and lacks the Orbit-specific closed-card check for zero-visit bookings.
Do not enable Orbit on this snapshot. Historical 13-file MAX and Photos
contracts cannot be used to rebind this 14-file release.

For an authorized release run
`node verify_bundle.mjs ABSOLUTE_BUNDLE_DIR` before transfer and again on 147,
passing the locally recorded manifest digest as `--expect-manifest-sha256 SHA`
on 147.
Install it into a new root-owned mode-0700
`/opt/padlhub-lk1-unpaid-cancel/releases/<sourceCommit>` directory, run
`npm ci --omit=dev --ignore-scripts` there, and run
`node verify_bundle.mjs --installed ABSOLUTE_RELEASE_DIR` afterward. The
preinstall verifier rejects extra files, including `.npmrc` and `node_modules`.
`npm ls --omit=dev`, `node --check` on both entrypoints, and
`systemd-analyze verify` on the unit must pass before an atomic `current`
symlink switch. Copy that verified unit into
`/etc/systemd/system/lk1-unpaid-cancel.service`, preserving any old unit for
rollback; then `systemctl daemon-reload` and verify `systemctl cat` and the
unit fragment path and SHA-256 against the bundle before starting. Preserve
the previous release and symlink target for rollback. The source commit, manifest digest, lockfile hash,
installed dependency version, `current` target, service status, and sanitized
SHADOW log are the deployment readback. No source file or credential is edited
on the host. A failed service start restores the prior symlink and unit, reloads
systemd, and restarts the prior release; any ambiguous `INTENT` is reconciled
before restart. A detected runtime drift exits with code 78 and a fixed reason;
the unit explicitly prevents automatic restart for that code. An operator must
review the changed flow and restart the service deliberately.

Before `ENFORCE_NEW`, compute `LK1_UNPAID_CANCEL_BINDING_SHA256` from the four
existing Node-RED PM2 `VIVA_SERVICE_*` values with the worker's
`lk1VivaBinding()` helper and put only the digest in the root-owned mode-0600
activation environment file. Set `LK1_UNPAID_CANCEL_NODE_RED_ADMIN_TOKEN_FILE`
to the root-owned mode-0600 `/etc/padlhub/lk1-unpaid-cancel-guard/service.token`
in a root-owned mode-0700 directory. This dedicated 256-bit opaque service token
uses Node-RED 4.0.9's supported `adminAuth.tokens` hook and exact `flows.read`
permission. It cannot deploy flows or read unrelated Admin settings/context.
It is independent of `.sessions.json`, editor login/logout and session expiry.
Never write/log credential values in source or release artifacts. Without the
protected file, `ENFORCE_NEW` stops before Mongo or Viva access.

`lib/lk1FlowReadTokenAuth.cjs` is part of the verified immutable worker bundle.
The source-driven `patch_lk1_flow_read_auth_settings.mjs` appends a guarded
settings adapter pinned to that immutable module path; it preserves existing
users/passwords/authenticate/default/session expiry and rejects preexisting token
hooks/modules/custom headers. Retain the immutable release referenced by settings
until a reviewed auth rollout removes that reference; worker release cleanup must
not delete the active auth module. Generate the token only on the server. The hook
reads its protected file on every request, uses full constant-time digest
comparison and fails closed on unsafe/missing files. Atomic file rotation revokes
the previous token on the next authentication request, without editing sessions.

Settings rollout requires exact live settings/flow/PM2 preimages, backup and one
reviewed Node-RED restart with worker stopped and no outstanding INTENT/REVIEW.
Verify actual installed auth middleware in an isolated fixture: service flows
read succeeds, writes and unrelated reads fail, expired editor session does not
affect service access, existing editor access remains valid. Never probe Admin
writes on production. Then verify live active-flow/revision equality, unauth401,
protected file custody and the unchanged cohort/cursor on worker restart. A new
payment observation window is unnecessary when only this authentication adapter
changes; payment classifier/worker logic and its prior acceptance stay unchanged.
Rollback restores exact settings/env/current and rebinds the guard; after the old
session expires it cannot promise ENFORCE and must leave the worker stopped if
service authentication is unavailable.
The worker for the coordinated Friendship-special/residency release pins full-flow
`9260954f988dd396c0b22f3dbe792a2b45e5244c2e07c9485cca76b555a80fc6` and gateway
`bca5774dc55b6a0d4eb271496a0c14b8b5aea2c80d7c1f94a67eb3771f3bbd89`.
Build/install this clean pushed bundle together with that reviewed flow; the old
bundle remains paired with source flow `3d454ddace61985d4a1d6d92790fcfd25aa7ac8f26911c145c50bd83394e8383` for rollback.
Stop the existing worker and wait for exit before switching either side. Preserve
its prior mode, cohort, cursor, binding and protected token. This coordinated
source-only pin refresh does not authorize a new cohort or mode activation.

The unit defaults to `OFF`. Activate `SHADOW` with a root-owned mode-0600
`/etc/padlhub/lk1-unpaid-cancel.env` containing only mode, tenant, and a fresh
new-cohort cutoff. Keep the service stopped while applying or rolling back any
Node-RED flow, even though its runtime pin also stops writes on detected drift.
Wait for process exit before changing the flow; then restart in `SHADOW` and
check the new runtime pin. Never switch to `ENFORCE_NEW` as part of installation.

For activation, pin the deployed gateway and Viva cancel API contracts, set a
fresh cohort cutoff, observe a full payment-deadline window in `SHADOW`, and
verify an exact natural case in Viva and Mongo after activation. Test graceful
stop, token refresh/rotation, backup, and restart first. A read-only 147 probe
on 2026-09-29 showed one `ELIGIBLE` in an eight-hour diagnostic cohort; two
transactions were not `UNPAID` and three other operations failed closed on
binding/state checks. That probe did not authorize writes or satisfy the full
new-cohort observation window.

The operator confirmed on 2026-09-29 that a Viva payment link lives 25 minutes,
an expired transaction cannot be paid, and a payment begun before expiry cannot
settle as `PAID` afterward. The classifier therefore waits
until both `paymentDueDate + 60 seconds` and `createDate + 26 minutes` and
requires a fresh exact `UNPAID` immediately before cancel. If provider behavior
changes, stop the worker.
An aggregate read-only 147 probe found `createDate` and `paymentDueDate` in all
nine sampled LK1 event transactions; their provider due time was 20 minutes
after creation. The 26-minute bound protects the extra five minutes of link
life even when the earlier provider due time has passed.
The final transaction GET prevents local claim release if an unexpected payment
appears and leaves that operation for manual reconciliation.

### Free-cancel gate ordering hotfix (2026-11-12)

`patch_live_lk1_free_gate_order.mjs` consumes a fresh verified private 147
workspace and changes only `lk_subscription_booking_router_20260804.func`.
It moves cancellation dispatch behind daily-visit helper initialization;
allowance decisions, claims, payment and booking contracts are unchanged.
Both free-cancellation and daily-visit composers preserve that order.
`lk1FreeGateOrder.test.mjs` reproduces the former exception and exercises
preaccept/booking continuations, pending cancellation and invalid reads.
With `LK1_FREE_GATE_LIVE_SOURCE` it verifies the entire exact candidate router.

The worker guard pins the resulting flow and router hashes. Deploy the flow
and a verified worker bundle from the same clean pushed task commit together:
stop/wait for the existing worker, guarded flow preflight/apply with exact
backup, active-flow and runtime checks after settling, then switch to the
verified bundle and restart the worker with its unchanged environment, mode,
cohort, cursor and token. Never reset operation records or replay client
bookings as part of this release. Stop on source/lease/binding drift or a new
router exception. Exact source rollback must also restore the prior matching
worker bundle; no settings, credentials, provider or historical-data rollback.

### Future scan and refunded rejoin on 147

The LK1 booking team owns this paired profile for operators and customers retrying a
training or tournament booking. Only the explicit `--future-147` build uses it. The
default, Orbit and `--locked-147` payloads retain their original contracts.

1. With a fresh verified external preimage, run
   `node scripts/patch_live_lk1_refunded_rejoin.mjs INPUT_FLOW NEW_PRIVATE_OUTPUT`.
   The exact graph contract permits only `lk_subscription_booking_router_20260804:func`
   on the existing POST /lk/subscription-bookings path. No new routes or credentials.
   The command writes an offline full graph. Never import an isolated tab.
2. On a clean checkout run
   `node scripts/lk1_unpaid_cancel_service/build_bundle.mjs NEW_PRIVATE_DIR --future-147`.
   Compare the candidate graph and router hashes with both worker pins. Verify
   the manifest as above. Reject any different input or graph drift.
3. Before any authorized cutover, check editor state, active graph, worker health,
   pending writes and alternate payments. Rehearse locally and review the SHADOW
   results for all three phases separately. Stop the old worker and verify its lock
   is free before changing the graph. Use the reviewed deployment procedure, check
   the exact active and disk graph and the 401 guard, then switch the worker as a pair.
   Keep the old bundle, cursor and matching graph together.

Only unclaimed money operations use the future filter before pagination. A start
crossed while scanning produces SERVICE_STARTED. Broken bindings remain visible.
INTENT recovery still covers started events. The page budget stays at 100. Wait
two seconds between full pages and 30 seconds after wrapping. MongoDB outage
backoff remains two minutes. These waits exclude processing and provider latency.

The worker confirms a full COMPLETED refund twice against one cancelled ONE_TIME
booking, the original transaction, product, owner, exercise, amount and zero-visit
decision. A majority write conditional on the entire original document records
CANCELLED_REFUNDED_BOOKING and its receipt. No provider command, visit adjustment,
new payment or automatic booking follows. The existing rejoin response offers a
new operation ID for an explicit retry. The ordinary eligibility and price checks
still apply. SHADOW only reports WOULD_RELEASE_REFUNDED. Partial or ambiguous
evidence requires review. Elapsed events are outside this synchronization.

Inspect journal JSON for SCAN_COMPLETE. SCAN_PARTIAL never establishes a full
count, including after a cursor resume. durationMs covers the pass and intervalMs
measures successive starts. slow flags either over five minutes. activeOverdue
counts verified active unpaid bookings **when seen**, before any action. Compare
oldestOverdueMs, cancelled, refunded, paidElsewhere, unknown, openIntents and
openReviews. A null oldest age means no confirmed instance was observed.
Investigate missing summaries, slow passes, unknowns or pending work before
assuming a zero backlog. A payment mismatch, unexpected command or binding drift
requires stopping the worker, preserving the cursor and reconciling receipts.
Never replay an uncertain command. After refund releases the old gateway does
not understand those receipts. Reconcile affected operations and successors before
any separately approved rollback. Restoring binaries cannot undo external actions.
