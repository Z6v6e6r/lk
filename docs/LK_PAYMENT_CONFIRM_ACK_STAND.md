# LK game confirmation receipts

This candidate instruments four existing POST routes on the frozen `66c64e44` graph.

| Handler | Routes |
| --- | --- |
| One game | `/lk/games/payment/confirm`, `/lk/games/confirm` |
| Composite | `/lk/games/composite/payment/confirm`, `/lk/games/composite/confirm` |

The builder changes three Function nodes and adds receipt stages to the existing game and composite tabs. It keeps existing ingress URLs and successful response bodies. It leaves generic game create/draft and other payment or callback paths outside this change. Give it a frozen graph and new private outputs outside the repository. The builder performs local file I/O only.

```bash
node scripts/patch_live_confirm_operation_receipts.mjs /private/source.flow.json /private/candidate.flow.json /private/graph-delta.json
node --test scripts/tests/confirmOperationReceipts.test.mjs
```

A game confirmation requires its original `paymentRef` and one matching existing record. A primary/majority read checks the requested game and tenant and rejects duplicate rows or inconsistent reference fields. The update binds the exact BSON `_id` and the observed revision fields. It uses no upsert. The short game alias requires explicit `action: "confirm"` or `_action: "confirm"`, preserving the existing canonical route default and rejecting other actions on confirm routes. Existing game payment recovery can read its prior result. A repeated game confirm receives a correlated `409` with the distinct receipt outcome. Validate older callers before any release.

A composite confirmation chooses the original selector in the existing precedence order, `compositeId`, `paymentRef`, `dedupeKey`. It checks uniqueness under primary/majority and binds the write to the observed BSON `_id`, selector and status/`updatedAt` preimage. A sequential acknowledged composite repeat can return the existing record after a fresh majority read. Ambiguous, conflicting or still-pending operations never send a second business write.

In `games.lk_confirm_operation_receipts`, Mongo's unique `_id` binds the family and logical original key. The receipt records the lookup key hash, intent hash, hashed resolved target, exact server-generated business audit event ID when applicable, and acceptance/acknowledgement timestamps. It contains no request or response body. The initial `ACCEPTED` receipt must be majority-acknowledged before dispatch. The guarded business write must return exactly one acknowledged changed row with the configured majority/journal write concern. For an existing composite no-op, use exact primary/majority readback. The terminal `ACKED` update must itself succeed before HTTP 200. The response includes the receipt ID in `X-LK-Operation-Receipt`.

A failed or ambiguous response after acceptance leaves `ACCEPTED` for a read-only reconciliation by the original key, resolved target and retained audit event. A durable receipt can support an operational drain when combined with complete ingress coverage and a verified boundary for new admissions. It covers these handlers only. Future operational qualification must verify permissions to the new collection, the real Mongo topology and driver, matching graph/launcher/worker pins, old readers and callers, and treatment of outstanding receipts across rollback. The stand uses synthetic data and does not qualify a live switch.
