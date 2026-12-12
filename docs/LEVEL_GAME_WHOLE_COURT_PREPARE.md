# LK1 LEVEL whole-court preparation

`POST /lk/level/whole-court/prepare` takes the authenticated actor's Viva bearer and a JSON object with `draftId`, `draftRevision`, `operationId` and `acceptedAmountMinor`. These fields must match an issued draft and a fresh full-court price for the exact station, room and time window. The route reads the authenticated provider profile, resolves its LK1 actor and tenant, and checks the majority-read draft against its immutable issue claim. It evaluates the saved restriction through CUP D04 using the same `level-game-range-expansion-v2` parser as GAME. An unavailable or stale result fails closed, including an unavailable result returned in SHADOW mode.

A successful response is an actor-bound, nonbinding preparation result. It carries the original draft and operation IDs, draft revision, station, room, slot, time window, level restriction, RUB amount and the earliest expiry of the draft, slot, quote or verdict. Payment admission must independently verify its inputs. This route does not issue a draft, claim capacity, enqueue, book, create a transaction, expose a payment link or settle a payment. The existing private signed reserve/confirm contracts are unchanged.

`listenLevelWholeCourtPrepare` in `scripts/lk1_game_whole_court_prepare_service/server.mjs` binds to `127.0.0.1` and accepts trusted, explicit dependencies for the actor lookup, issued-draft reader and the two read transports. `createLevelWholeCourtIssuedDraftReader` supplies the read-only adapter for the existing draft and issue-claim collections. The full-court reader reuses the slot and price parser. It skips the separate subscription/FPR preview only for this reader mode. Existing schedule requests keep their pricing path and response shape.

```sh
node --test scripts/tests/levelPublicWholeCourtPrepareHttp.test.mjs scripts/tests/gameCreateScheduleRead.test.mjs
```

The HTTP fixture uses a real IPv4 loopback ingress and CUP fixture. All Viva reads and Mongo responses are synthetic. Configuration, published ingress, actor and draft provisioning, the payment owner and any activation remain separate operational inputs. No production config is included.
