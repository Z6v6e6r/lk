# LK1 Residency CREATE admission

`POST /lk/games/split/create` handles Residency as a percentage discount on the individual share. The catalog restrictions used for Viva visit packs are not the policy for that benefit. An owned, exact Residency instance is passed from the advisory phase into the existing bound LK1 CREATE attempt. The advisory phase retains the standard tariff read when needed and does not call the CUP refresh endpoint.

The bound attempt follows the existing authenticated CUP refresh, exact policy and event checks, Viva ownership and term readback, trusted tariff, and guarded persistence before creating an exercise. The existing pre-booking recheck still applies. With a trusted base of 250,000 kopecks, the policy charges 175,000 kopecks. The booking uses `ON_PLACE` without a subscription ID or visit count. The monetary checkout uses the existing confirmed-booking and transaction readback checks.

The offline composer `scripts/patch_nodered_residency_create_admission.mjs` accepts a verified private Node-RED workspace and creates `candidate.json` and `report.json` in a new private external directory. It changes only `func` on `lk_subscription_booking_router_20260804` and `lk_subscription_booking_finalize_20260804`. Both reviewed preimages must match. The new handoff state fails closed with the old finalizer. A later release must validate and apply both together.

The production graph regression requires `RESIDENCY_CREATE_ADMISSION_FIXTURE` pointing to the exact private source snapshot. It executes function bodies with synthetic CUP, Viva and Mongo replies. Do not start the production graph or check the snapshot into Git.

## Paid instances and interrupted attempts

Viva can report a paid Residency instance as `NEW` with empty native activation and expiry dates. For an authenticated bound split CREATE and its booking recheck, LK1 accepts the verified CUP purchase window as the monetary validity window. The ownership, tariff, policy, freeze and durable write checks still run. The resulting booking remains `ON_PLACE` with zero subscription visits.

`POST /lk/games/split/create` returns a terminal conflict when the bound Residency attempt fails the selected checks before reservation or provider dispatch. The check button uses only `GET /lk/games/split/create-result`. A terminal response to CREATE lets the organiser submit the same intent again explicitly. A missing operation during a status check remains unresolved. A confirmed Residency result uses its persisted binding and returns its original checkout while the payment deadline is still open.

`scripts/patch_nodered_residency_create_recovery.mjs` generates the successor graph and exact comparison contract from a verified private workspace. It changes only the booking router and the split CREATE result handler. The cancellation worker must be bound to the resulting graph and router hashes before serving traffic on that graph. A release must verify the server path and the compatible worker before the updated browser enables explicit retry. `RESIDENCY_CREATE_RECOVERY_FIXTURE` runs the historical failure and the successor flow with synthetic provider responses, including a 1,500 ₽ base, 1,050 ₽ checkout, zero visits, and failure cases before dispatch.
