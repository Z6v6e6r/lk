# LK1 Residency CREATE admission

`POST /lk/games/split/create` handles Residency as a percentage discount on the individual share. The catalog restrictions used for Viva visit packs are not the policy for that benefit. An owned, exact Residency instance is passed from the advisory phase into the existing bound LK1 CREATE attempt. The advisory phase retains the standard tariff read when needed and does not call the CUP refresh endpoint.

The bound attempt follows the existing authenticated CUP refresh, exact policy and event checks, Viva ownership and term readback, trusted tariff, and guarded persistence before creating an exercise. The existing pre-booking recheck still applies. With a trusted base of 250,000 kopecks, the policy charges 175,000 kopecks. The booking uses `ON_PLACE` without a subscription ID or visit count. The monetary checkout uses the existing confirmed-booking and transaction readback checks.

The offline composer `scripts/patch_nodered_residency_create_admission.mjs` accepts a verified private Node-RED workspace and creates `candidate.json` and `report.json` in a new private external directory. It changes only `func` on `lk_subscription_booking_router_20260804` and `lk_subscription_booking_finalize_20260804`. Both reviewed preimages must match. The new handoff state fails closed with the old finalizer. A later release must validate and apply both together.

The production graph regression requires `RESIDENCY_CREATE_ADMISSION_FIXTURE` pointing to the exact private source snapshot. It executes function bodies with synthetic CUP, Viva and Mongo replies. Do not start the production graph or check the snapshot into Git.
