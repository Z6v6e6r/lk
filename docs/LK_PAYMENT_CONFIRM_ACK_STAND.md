# LK game confirmation receipts and drain

The candidate instruments eight existing POST routes on the frozen `66c64e44` graph.

| Scope | Handler | Routes |
| --- | --- | --- |
| PadlHub | One game | `/lk/games/payment/confirm`, `/lk/games/confirm` |
| PadlHub | Composite | `/lk/games/composite/payment/confirm`, `/lk/games/composite/confirm` |
| Pade Prime | One game | `/pade-prime/lk/games/payment/confirm`, `/pade-prime/lk/games/confirm` |
| Pade Prime | Composite | `/pade-prime/lk/games/composite/payment/confirm`, `/pade-prime/lk/games/composite/confirm` |

The builder preserves the existing ingress URLs and successful response bodies and adds the receipt stages to each handler. Draft, create, and other payment or callback paths are outside this graph delta. The builder reads a frozen graph and creates new private output files.

```bash
node scripts/patch_live_confirm_operation_receipts.mjs /private/source.flow.json /private/candidate.flow.json /private/graph-delta.json
node --test scripts/tests/confirmOperationReceipts.test.mjs scripts/tests/gameConfirmReceiptClient.test.mjs
```

## Acceptance and reconciliation

A game confirmation requires its original `paymentRef` and one matching game and tenant. The primary/majority read rejects ambiguous or inconsistent references. The update binds the exact BSON `_id` and the observed revision fields. The short alias requires explicit `action: "confirm"` or `_action: "confirm"`. A composite confirmation resolves the selector in the existing order of `compositeId`, `paymentRef`, and `dedupeKey`, then binds one matching record by BSON `_id`, selector, status, and `updatedAt`.

In `games.lk_confirm_operation_receipts`, the unique V2 `_id` partitions the logical operation key by namespace and handler family. The document stores hashed selector, intent, and target values, the original server-generated business audit event ID when applicable, and acceptance and acknowledgement timestamps. It contains no request or response body. The initial `ACCEPTED` receipt must be acknowledged by majority before dispatch. The guarded business update has upsert disabled. It must return exactly one acknowledged changed row with majority/journal write concern. A terminal composite no-op uses exact primary/majority readback. The terminal `ACKED` transition must complete before HTTP 200. Responses with a bound receipt include `X-LK-Operation-Receipt`.

After an ambiguous ACK, the original request can reconcile the receipt with the same intent and resolved record. A primary/majority read proves the original audit event on that record, or proves the exact no-op state where applicable. A conditional majority update records `ACKED` without redispatching the business update. A missing proof leaves `ACCEPTED`. A terminal receipt already written before loss of its reply is also readable.

For a typed pending or acknowledged 409, or a typed unverified or draining 503, clients can send one readback-only request with `receiptRecovery: "readback"` on the same origin, URL, and original operation. A generic 409 or conflicting receipt cannot trigger this automatic POST. A game's typed acknowledged response uses the existing payment-sync GET and exact game/reference validation. A composite readback must return the original composite ID and expected terminal status. The open composite screen retains the original ID while pending, through selector changes and until unmount. An already-loaded legacy graph ignores the readback field. Verify coherent routing throughout the request and its readback before releasing these clients. The V1 receipt schema was used on a stand and has a different identity. Prove a deployment or rollback policy if V1 data is ever present in the target journal.

## Drain witness

Configure the Node-RED `confirmReceiptMemory` in-memory context store and a dedicated control file under a directory protected against untrusted writes or replacement. `LK_CONFIRM_RECEIPT_CONTROL_FILE` points to an absolute, single-link regular file owned by the configured `LK_CONFIRM_RECEIPT_CONTROL_UID` (defaults to root), with group and other write access disabled. The exact content `run\n` enables new admission. Atomically replace it with `drain\n` to close admission and allow unresolved receipts to be reconciled without reloading flows. Then atomically replace it with `sealed\n` to stop registering new reconciliation writes while allowing readback of acknowledged receipts. A missing or invalid gate acts as sealed.

With the gate sealed, measure the same process generation before and after the primary/majority count of `ACCEPTED` receipts across both namespaces. Verify that the gate stayed sealed, both in-flight measurements are empty, and the durable count is zero. Keep the gate sealed across the witness and lease boundary. A nonzero durable count requires returning to drain mode for reconciliation before taking a fresh sealed witness. The in-memory tracker counts work admitted before closing and reconciliation writes. An ambiguous initial claim retains its tracker entry so a zero durable count after an uncertain command cannot prove quiescence. It requires operator investigation. The stand uses a loopback-only observer. The candidate adds no public drain route.

Before a live switch, verify ingress coverage beyond these eight routes, any pre-instrumentation work, the operator readout, permissions and Mongo topology, graph/launcher/worker pins, and outstanding receipts across rollback. The standalone rehearsal uses synthetic records and has no provider traffic.
