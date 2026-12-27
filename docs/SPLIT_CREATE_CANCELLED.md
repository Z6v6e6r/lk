# Subscription split CREATE after cancellation

POST `/lk/games/split/create` uses the existing operation identity on replay.
The read-only preflight skips seat recovery. The normal finalizer emits fresh
JSON headers and drops upstream HTTP framing. A pending CREATE is resolved by
GET `/lk/games/split/create-result` for the same operation.

For a zero-charge visit released by the dead-hold reconciler, the reader
requires a matching actor, subscription, saved quote and time slot, a cancelled
empty exercise and cancelled booking in Viva and an unchanged majority read.
Only then may GET return 409 SPLIT_CREATE_CANCELLED. Missing, changed or
contradictory evidence keeps the attempt pending. A confirmed booking keeps the
existing recovery contract. Cancellation does not prove a visit credit.

The cabinet stops polling on a bound cancellation. Only an explicit new click
uses a deterministic successor and the regular booking checks. No automatic
POST follows GET. Persisted refs can resume reads. They cannot prove cancellation.

Compose from the pinned live input using `composeCancelledCreate` in
`scripts/patch_live_split_create_cancelled.mjs`. Only the function bodies of
`lk_subscription_booking_router_20260804`, `lk_subscription_booking_finalize_20260804`
and `lk_split_create_result_handler_20261113` change. Keep the prior graph and
widget release for rollback. Rehearse both outcomes with synthetic provider
responses and verify real bookings by reading only.
