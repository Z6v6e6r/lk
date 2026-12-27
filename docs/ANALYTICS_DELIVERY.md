# LK analytics delivery

The widget sends queued analytics to POST `/lk/analytics/events` on each configured
origin. The reserve gateway shares the production database. Older builds can POST
the same envelope to `/lk/analytics/event`. Both routes share one collector.

A successful response follows an acknowledged MongoDB upsert. Timeouts, transport
errors, 404 during a restart and 5xx keep pending events for retry. A confirmed
`INVALID_ANALYTICS_EVENT` removes only the rejected record. Replay also runs on
startup, focus, pageshow and online. Storage remains bounded to 100 records and
depends on browser storage availability. Web Locks coordinate queue edits when
available. Booking timing and customer steps retain best-effort delivery.

## Release and recovery

1. Run `node --test scripts/tests/clientErrorDiagnostics.test.mjs`. The exact-head
   GitHub job runs the concurrent upsert case on its disposable MongoDB service.
   For a disposable local service on 127.0.0.1 port 27017 set
   `LK_ANALYTICS_LOCAL_MONGO=1`.
2. Verify the approved games.events handle with `analyticsDeliveryIndex(events)`
   from `scripts/analytics_delivery_index.mjs`. Only after approval run with
   `{apply: true}`. Verify the unique partial index `lk_analytics_delivery_v1`.
   Earlier documents retain their ObjectIds and remain outside the partial index.
   Dedupe begins with keyed writes. Previously stored legacy events are not backfilled.
3. Compose `candidate.flow.json` and `contract.json` from the verified private
   `source.flow.json` using `composeAnalyticsRelease`. The patch updates
   `diag_ingest_17cd943f9a72e572` and `bbae8103e401a034`, adds the compatibility
   input, a scoped catch and a write receipt, and detaches the raw debug taps.
   Use the reviewed-flow release procedure. Preserve earlier graph and widget
   versions. A rollback to the old collector leaves the partial index in place.
4. Verify the active graph, send a synthetic non-personal envelope repeatedly
   through both routes and count its single MongoDB record. Publish the full
   widget set and verify hashes, retry behavior and server health.

Client errors reuse the diagnostic ID. Page opens keep their own event ID.
Older timestamped envelopes without IDs use their serialized contents for replay
identity. A sample with neither stable identity nor timestamp cannot be reliably
deduplicated. Never log request bodies, phone numbers, referral values or tokens.
