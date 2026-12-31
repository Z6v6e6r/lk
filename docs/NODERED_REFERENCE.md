# 🔴 Node-RED Потоки — Справочник

## Game subscription preview server clock

Successful `POST /lk/subscriptions/game-price-preview` responses add `serverTimeMs`
(epoch milliseconds sampled in `lk_subscription_price_preview_20260908_final`
when constructing the response). Quote fields, error envelopes and `no-store`
remain unchanged. Existing clients ignore the additive field. Game CREATE/JOIN
preview validates freshness against that server clock, conservatively adding the
whole request duration measured by `performance.now()`; device wall-clock changes
do not affect eligibility. Future quote timestamps are also checked against the
unadjusted server timestamp. Slow responses may therefore be refused conservatively.
An accepted display snapshot remains stable for the unchanged selection; the
authoritative CREATE/JOIN independently revalidates price and allowance.

Deploy the backend capability before the frontend: the new client rejects missing
or malformed `serverTimeMs`. For an existing graph, use
`composeSubscriptionPreviewServerTimeArtifacts` from
`scripts/patch_nodered_subscription_price_preview.mjs` with a fresh verified live
snapshot. It pins the installed final-function SHA-256 and permits only that node's
`func` to change; it returns candidate bytes and an exact graph contract, without
deployment, policy changes or generated imports/exports. The historical composers
remain unchanged. On rollback, restore the frontend before removing the backend
clock field. TLS, `no-store` and final server validation remain necessary; the
response clock itself does not authenticate a replayed response.

## «Дружба.Патриоты»: обычная механика «Дружбы»

Owner decision 2026-10-21: product `37ab3713-4431-4815-96ba-d7ece76a9241`
copies the installed ordinary Friendship rule and daily seat. The focused
[candidate, checks and recovery](LK1_PATRIOTS_FRIENDSHIP_20261021.md) supersedes
the older bespoke Patriots rollout. It changes only the existing booking and
price-preview routers; preparation does not activate production or fix the landing routes.

## «Дружба.Пулково»

Focused candidate for the existing booking gateway and game-price-preview router:
[policy, exact preimage, verification and guarded recovery](LK1_PULKOVO_FRIENDSHIP_20261016.md).
The candidate copies the installed ordinary Friendship rule; source readiness is not activation.

## Subscription instance limits

The LK1 HUB rule counts active bookings and used/reserved daily free game minutes
by `(tenantKey, actorClientId, clientSubscriptionId)`. The same product, label or
owner does not combine purchased instances. Card bookings do not consume these
subscription counters. The evaluator accepts `SUBSCRIPTION_BENEFIT_ONLY` usage;
actor-wide `ALL_BOOKINGS` input is rejected for the HUB rule.

The booking gateway filters the loaded operations by the normalized selected
instance ID, preserving equality across UUID casing in existing records. Preview
`POST /lk/subscriptions/game-price-preview` loads bookings and operations once for
the batch, then uses that same calculation for each requested ID.
Provider history uses the same instance filter; covered bookings are deduplicated
against operations, and FAILED/RELEASED operations do not reserve minutes. A ledger
row without an instance ID fails closed instead of granting an unproven allowance.

The preview generator `scripts/patch_nodered_subscription_price_preview.mjs`
exports and binds the booking gateway's top-level `lk1FreeFirstEventCovers` and
`exerciseDirectionId` in `canonicalUsage`. Missing bindings caused runtime
`ReferenceError` exceptions reported as `PRICE_PREVIEW_UNAVAILABLE`. Optional roots
are selected from top-level declarations, so older gateways with step-local
coverage still compose. Synthetic execution checks live in
`scripts/tests/lk1PlanRulesPreview.test.mjs`; source generation does not activate
the fix. Production activation requires a separately approved candidate from a
fresh exact live flow, preserving the installed usage block and direction scopes.

`patch_nodered_subscription_instance_limits.mjs` exports a local candidate composer
for four function bodies: booking router, managed evaluator, preview router and
preview evaluator. It requires exact function preimages and preserves the graph,
initializers and other nodes. Activation must update all four together from a fresh
verified live source. No stored counter, booking, debit or policy value is rewritten.
Rollback of source cannot reverse provider bookings made after activation.
The existing distinct-operation read/decide/insert race is unchanged: these
calculations are instance-scoped, but atomic quota reservation under concurrent
requests is not proven. This remains separate follow-up work.

## Subscription calculation repair (2026-10-02, activation separate)

`POST /lk/subscriptions/game-price-preview` derives all lexical dependencies of the
installed booking usage block and uses the exact installed managed evaluator.
This keeps per-instance counters and first-event/Topokraty rules aligned with
booking, including provider bookings that already reserve an allowance.

After ownership is proven for every requested instance, a successful metadata
lookup with no matching row makes only that instance `UNAVAILABLE`. Conflicting,
duplicate, foreign or malformed metadata, failed common reads and an unconfirmed
tariff still reject the whole preview. An unavailable quote never supplies a
discount. Failure logs contain a bounded code, stage and correlation ID. Event
preview failures also log the validated `exerciseId`, `tariffCount` and `reason`.
An unknown count is `null`, never zero. Tariff refusal response details carry
these same fields before the existing shape observations, so the client's
400-character error summary retains them in `client_error.context.response`.
`LK1_EVENT_TARIFF_AMBIGUOUS` distinguishes `empty_tariff_list`, `multiple_tariffs`
and `invalid_tariff_record`. Refusal status codes are unchanged.
The source nodes touched for this diagnostic change are
`lk_subscription_price_preview_20260908_router` and `_final` on
`POST /lk/subscriptions/game-price-preview`. No flow import/export is generated;
activation requires a fresh verified live preimage and a separately authorized
focused candidate. Owner: LK1 backend; audience: incident investigation. Stop on
unexpected data in diagnostics; restore the reviewed function preimage to stop
logging the new fields. Logs exclude request bodies, tokens and raw tariff rows.

For LK1 group training and tournament subscription checkout, the preview and
HTTP booking routers accept a complete pair of distinct valid one-time
`SERVICE` products for the same exercise. They select the lower regular `cost`
in kopecks regardless of order. Trial prices never determine this choice.
Ties, duplicate IDs, invalid or partial pairs, and larger lists still fail closed.
Single-tariff validation, subscription eligibility, usage limits and split games
are unchanged. The subscription panel uses the same selector. Booking rechecks
the chosen product ID and amount before dispatch and refuses a changed quote.
The LK1 backend owner can build the focused two-router candidate with
`composeEventTariffPair` in `scripts/patch_nodered_event_tariff_pair.mjs`.
Stop on preimage drift. A separately authorized rollback restores both reviewed
router preimages and the matching widget release.

Interfaces without a subscription selector rank confirmed eligible quotes by
amount (free first, then cheapest), with instance ID as a stable tie-breaker.
The selected quote's exact instance ID goes into booking. Interfaces with a
selector retain the explicit selection. Game candidate filtering requires one
visit; the authoritative evaluator determines the charge and overage.

`scripts/patch_live_subscription_calculation_repair.mjs` prepares a candidate from
a fresh verified private workspace; it never applies it. It pins the reviewed
full source and function preimages and changes only `func` on these four nodes:
`lk_subscription_price_preview_20260908_router`, `_evaluate`, `_final`, `_error`.
The booking router/evaluator, topology, initializers and data remain unchanged.
The focused composer also retains the installed club-only refusal through the
existing reviewed Topokraty generation wrapper; it does not change booking policy.
Patriots club-game scope is enabled only when both the supplied booking classifier
and evaluator support it. Composing against the earlier PRO-only generation keeps
its existing game eligibility; refreshing a router cannot activate a newer policy.
Usage: `node scripts/patch_live_subscription_calculation_repair.mjs --workspace
/private/live --output /private/new/candidate.json --report /private/new/report.json`
(output parent must exist, be canonical and mode 0700; outputs must be new).
Source drift requires a new audit, never a hash override. Before separately
authorized activation, validate the exact graph contract and fresh live source;
retain the private preimage for a guarded four-function rollback. Rollback of
source cannot reverse subsequent provider bookings. Concurrency guarantees are
unchanged. Offline production-snapshot tests use the private
`LK_CALCULATION_REPAIR_FLOW_FIXTURE`; portable regression tests run in CI.

## Subscription product identity (implementation, activation separate)

Owner: LK subscription gateway. Audience: LK users of the existing Viva tenant.
The instance/product association is persistent metadata, not entitlement or a
cached balance. No sales flag, policy percentage, visit debit or payment formula
is changed by this increment.

- `GET /lk/subscriptions/product?subId=<instance>` requires the user's Bearer.
  The existing `apiFetchSubscriptioName` signature remains compatible but ignores
  phone and returns `{sertName}`. It verifies end-user profile and current owned
  subscriptions even on a hit. Wrong owner is rejected; phone is never authority.
- The LK1 cabinet can read up to 12 distinct names with
  `GET /lk/subscriptions/product?subIds=<instance>,<instance>`. The same authenticated
  route reads the current Viva profile and complete owned list once per batch.
  It verifies instance, owner and product aliases for each requested ID. HTTP 200
  returns `{content:[{subscriptionId,sertName}]}` with the names it verified. An
  unavailable individual item is omitted. Failed account proof fails the request.
  Each metadata miss can still require its own Admin detail and existing Mongo lease.
  The batch has a 25-second resolver budget and never authorizes bookings.
- The cabinet waits up to 500 ms for renewal history to join the visible cards'
  name request. Cards render while both loads run. Later history can send a second
  batch for IDs that have not been attempted. The old singular route contract is
  available for existing clients and product identity consumers.
- Prepare the change with `scripts/prepare_subscription_name_batch_release.mjs`
  against a fresh private 147 workspace. The reviewed candidate replaces only the
  three product Function node bodies. Publish the verified backend before the
  frontend begins sending `subIds`. The Nginx path and configuration are shared.
- Collection `lk_subscription_product_identity` uses deterministic unique `_id`
  keys: `[instance, tenant, verified-client, instance]`, `[product, tenant, product]`,
  and `[lock, tenant, verified-client, instance]`. The existing MongoDB client is
  reused. Both LK hosts must use the same database for cross-host deduplication.
- Unknown instance: bounded, server-only Admin GET
  `/api/v1/clients/{verified-client}/subscriptions/{instance}` using the existing
  service token. Validate returned `subscriptionId`, `product.id` and `product.name`,
  then save the immutable mapping and one shared catalog name. Hits perform zero
  ADMIN reads. A new instance response updates the name for every instance of the
  same product. Current end-user product aliases, when present, must agree.
- Status, purchase/activation/expiration dates, restrictions and remaining visits
  are never persisted in this collection. HUB uses the current end-user row,
  verifies NEW first use or ACTIVE usability with the existing lifecycle helper,
  and requires a positive visit balance. Exercise availability remains required.
  Pre-provider-write recheck obtains the owned row again; refund/hold/expiry,
  zero visits, identity conflict or incomplete evidence stops the write.
- CREATE read-only preflight reads an already populated mapping/catalog; a cold
  mapping returns `SUBSCRIPTION_PRODUCT_NOT_READY` without ADMIN or Mongo writes.
  The ordinary LK subscription-name read populates it. Retry calculation after
  the label request succeeds; never silently fall through to legacy free rules.
- Cross-host misses use a 120-second Mongo lease, longer than the 60-second total
  resolver deadline. Contention waits at most 24 half-second intervals. Lost
  release ownership cannot return success. Updates use majority+journal ACK and
  readback. `_id` provides uniqueness without a separate migration/index build.

### Manual Node-RED refresh

In the new `Subscription product` nodes, edit the payload of **Refresh ONE cached
product: enter productId** to a product UUID and click the inject button. `once`,
repeat and cron are disabled. There is no public refresh endpoint. It reads the
catalog's known representative instance and re-fetches Admin details once. Only
its shared product name is updated; all instances display it on their next read.
The debug result contains only result/code/product/name. Errors retain the last
valid name. A confirmed change of the representative's product ID quarantines
that instance (`invalid:true`); it never automatically changes its mapping.
Quarantine requires separate provider reconciliation before repair.

The design uses the agreed invariant that a purchased instance keeps its product
ID. The supplied Admin response confirms the DTO shape; it is not independent
proof of lifetime immutability in Viva. An intentional provider-side reassignment
requires reconciliation. Name ordering uses observation time (host clocks must
be synchronized); names are display data and do not select HUB policy.

### Installation and stopping

Sources: `scripts/nodered_subscription_product_nodes/*.js` and
`patch_live_subscription_product_identity.mjs`. The pure composer extends the
reviewed HUB gateway by one output and adds the resolver graph. It verifies the
exact gateway preimage and preserves its initializer and policy globals. It
returns an exact-graph contract for the existing reviewed-flow installer; it
never imports or deploys. Full raw flow files stay in private external packets.
A fresh source-origin-verified live preimage is required at real apply.

Required deployment order, under separate exact-target authorization:

1. Install the backend graph on each intended LK API host using its freshly
   verified exact contract and the existing backup/readback procedure. Verify
   the Mongo client/database and service-token availability without exposing them.
2. Install `scripts/nginx/lk-subscription-product-guard.conf` in nginx **http**
   context; install the exact GET/OPTIONS location from
   `lk-subscription-product-location.conf` ahead of static `/lk/`. Use existing
   `patch_subscription_booking_proxy.mjs build-product` / `apply-product` modes:
   same source/candidate SHA checks and sibling backup as booking mode. Run
   `nginx -t` before reload; on failure restore the exact backups, no reload.
3. Verify unauthenticated GET rejects, OPTIONS advertises GET/Authorization,
   correct-owner warm lookup is successful, another owner is rejected, and a
   repeat lookup has no Admin request. The endpoint rate limit is 60/minute/IP,
   burst 20, excess 429. The client has a 35-second abort deadline, sequential
   fallback only for network/5xx, and no retry/fallback on 4xx. Correlation ID is
   propagated on provider reads and returned to the client without credentials.
4. Publish the reviewed frontend bundle only after backend/ingress work on every
   advertised API origin. Legacy `/seliger?type=get_sub_name` is preserved for
   unrelated server consumers; this frontend and patched booking gateway stop
   using it. No sales activation is implied by this installation.

Stop signals: `SUBSCRIPTION_PRODUCT_*` errors, missing/contradictory identity,
new unexpected provider writes, or unavailable backend route. Stop further
publication; preserve operation records and reconcile pending writes through the
existing gateway procedure. Do not clear the mapping collection or restore the
old free-fallback gateway while HUB rules are active. Restoring the prior static
bundle does not undo backend/cache/provider operations.

Local tests: `node --experimental-strip-types --test
scripts/tests/subscriptionProductIdentity.test.mjs
scripts/tests/subscriptionBookingNginx.test.mjs`. Set
`SUBSCRIPTION_PRODUCT_FLOW_FIXTURE` to a private retained exact HUB flow for
connected gateway/composition checks. Without it those two LOCAL checks are
explicitly skipped; pure resolver, lifecycle, identity and nginx/client tests
still run in CI. The changed API requires the regular typecheck/lint/build gate.


## Partner game membership API (deployable pilot v0.2, default-off)

- Отдельный M2M namespace: `POST /lk/integrations/v1/open-games/:gameId/members`,
  `DELETE /lk/integrations/v1/open-games/:gameId/members/:membershipId`,
  `GET /lk/integrations/v1/operations/:operationId`.
- Custom node package: `node-red/custom-nodes/partner-game-membership-api/`; request HMAC,
  one-time nonce, idempotency, scopes/station allowlist, canonical ownership и audit
  выполняются внутри server-only runtime.
- Private packet builder: `scripts/prepare_partner_game_membership_v02_packet.mjs`;
  требует fresh verified live workspace и clean exact commit, проверяет live namespace
  collision, но формирует отдельный minimal sidecar flow и custom-node package hashes;
  пишет только новый внешний `0700/0600` packet. Shared Node-RED `127.0.0.1:1880` и
  его flow/palette не изменяются; approved ingress target sidecar — `127.0.0.1:18894`.
- Real Viva provider pins Admin API v1 create/read/cancel calls, performs no mutation
  retry and is fail-closed before operation until mutation/revision/idempotency/ON_PLACE
  gates and server token are all ready. Synthetic provider remains loopback test-only.
- Disposable replica rehearsal: `scripts/rehearse_partner_game_membership_mongo.mjs`;
  accepts only loopback, replica discovery, exact `lk_partner_rehearsal_*` DB and ack.
- Полный контракт, threat model, test plan и вопросы внешней команде:
  `docs/PARTNER_GAME_MEMBERSHIP_API.md`.
- Route import, package install/restart, Mongo production prerequisites, secrets,
  ingress/mTLS, external Viva contract approval, deploy и activation остаются
  отдельными R3/R4 gates.

## Legacy game command prerequisites

- Source-only candidate builder: `scripts/patch_live_games_command_prerequisites.mjs`; it is pinned to the exact fresh live-flow SHA and adds no HTTP endpoint.
- Every registered `lk_games` writer must pass the source-fingerprint and graph-relation audit in `scripts/audit_legacy_game_revision_writers.mjs`.
- The active live `fn_patch` fingerprint is verified from the frozen flow node, while the combined candidate fingerprint is verified from `scripts/nodered_games_nodes/fn_patch.js`; these identities must never be collapsed into one registry hash.
- Result lifecycle replay recovers a missing saved game projection only when the current game revision still equals the durable outbox `sourceGameRevision`, then uses that exact revision for the fenced CAS before side effects are released.
- Viva provider execution is released only after an exact primary/majority read-back of provider row id, tenant, result id, and result revision.
- The source-only production migration wrapper audits a fresh database state digest, target fingerprint, exact release/live/candidate/package/runner/verifier/manifest hashes, a custodian-owned read-only release attestation, strict canonical backup/restore/quiescence/runtime evidence files, a domain-separated detached Ed25519 approval, and a one-time execution nonce with ambiguous-ACK recovery. The verifier exists, but production apply remains fail-closed while the source manifest is `UNBOUND`; see `docs/LEGACY_GAME_COMMAND_PRODUCTION_MIGRATION_RUNNER.md` and `docs/LEGACY_GAME_COMMAND_PRODUCTION_TRUST_ANCHOR.md`.
- The production release builder packages the exact runner/custom-node sources and complete installed MongoDB runtime closure. The guarded installer has a read-only `plan` mode and can only create a new commit-addressed custodian-owned release; it never updates a `current` symlink or restarts Node-RED. See `docs/LEGACY_GAME_COMMAND_PRODUCTION_RELEASE_INSTALL.md`.
- Runtime installation, migrations, mapping imports, flow import, provider calls, and gateway activation remain separate guarded R4 tasks.
- The subscription-only and legacy-prerequisite full-flow candidates are source-only and are not sequentially deployable. `scripts/prepare_lk1_subscription_enforcement_candidate.mjs` now builds the single unified source-only graph, but its production custody is `UNBOUND`; import/deploy remains forbidden until a separately approved R4 custody and rollout gate.

## Split booking lifecycle v2

- Initial candidate builder: `scripts/patch_live_split_lifecycle_v2.mjs`.
- Activation-cutoff hotfix builder: `scripts/patch_live_split_lifecycle_v2_cutoff_hotfix.mjs`; pinned to its exact live preimage and limited to the cleanup query and prepare function bodies.
- Creation router: `scripts/nodered_games_nodes/fn_split_router.js` performs booking read-back and owned-empty-exercise compensation.
- Cleanup query, prepare, router, response: `fn_split_cleanup_query.js`, `fn_split_cleanup_prepare.js`, `fn_split_cleanup_router.js`, `fn_split_cleanup_response.js`.
- Scheduler: inject `lk_split_cleanup_scheduler_20260822`, every 120 seconds, five-minute overlap lease.
- Runtime mode: `SPLIT_LIFECYCLE_V2_MODE=OFF|SHADOW|ENFORCE_NEW`; default `SHADOW`.
- Autonomous cohort cutoff: `SPLIT_LIFECYCLE_V2_ENFORCE_FROM=<RFC3339 timestamp with timezone>`; required in `SHADOW` and `ENFORCE_NEW`, otherwise the scheduler skips before lease and Mongo.
- Full contract and acceptance tests: `docs/SPLIT_LIFECYCLE_V2.md`.

## Split payment draft confirmation

- `POST /lk/games/drafts` is the only browser write before Viva redirect. The draft remains `PAYMENT_PENDING`; aliases and generic `POST /lk/games` are not payment-confirmation fallbacks.
- `POST /lk/games/payment/confirm` accepts `paymentRef` as lookup identity, loads the unique durable draft, and verifies the exact Viva transaction with server credentials. The client cannot supply authoritative paid status, amount, currency, transaction, booking, exercise, or player identity.
- Confirmation succeeds only for Viva `PAID` and exact transaction, booking, exercise, amount, currency, and available client identity matches. Pending, cancelled, failed, missing, mismatched, or duplicate evidence fails closed and does not publish a paid game.
- Before either callback or cleanup can publish, the verified Viva transaction is atomically claimed in `lk_game_payment_evidence_claims` under `_id=viva_transaction:<transactionId>` using only `$setOnInsert`, then read back and matched to exact game, `paymentRef`, transaction, and booking. A concurrent or replayed claim owned by another game fails closed.
- Source functions: `fn_game_payment_confirm_lookup.js`, `fn_game_payment_confirm_router.js`, `fn_game_confirm_write_ack.js`, `fn_game_upsert_args.js`, and the internal proof guard in `fn_create.js`.
- Confirm writes are fenced by the draft revision/`updatedAt`, use `upsert:false`, and do not emit a success response or autojoin before `acknowledged=true`, `matchedCount=1`, and an exact `PAID` Mongo read-back. Cleanup writes use the same stale-snapshot fence and emit `cancelledInLk=true` only after an acknowledged one-row update and exact status/paid/`updatedAt` read-back through `fn_split_cleanup_write_ack.js`.
- The existing 120-second split cleanup scheduler reconciles users who never return from Viva. A verified and atomically claimed late organizer payment promotes the durable game to `PAID`; unverified entries remain non-public.
- Guarded candidate builder: `npm run nodered:game-payment-confirmation:patch -- --input <fresh-live-flow> --output <candidate> --report <report>`. It is pinned to an exact live preimage, preserves the route set, and never imports or deploys the candidate.

## Что это и зачем

Node-RED — визуальный инструмент автоматизации. В этом проекте он выступает бэкенд-слоем между фронтендом (личный кабинет) и базой данных (MongoDB). Потоки обрабатывают HTTP-запросы от фронта и MAX-бота.

---

## Модульный workflow (обязательный)

Текущий рабочий процесс зафиксирован в отдельном регламенте:

- `docs/NODERED_MODULAR_WORKFLOW.md`

Коротко:

1. Источник: `node-red/modular/source.flow.json`
2. Метаданные pulled source: `node-red/modular/source.flow.meta.json`
3. Канон: `node-red/modular/lk.flow.modular.json`
4. Блочные импорты: `node-red/modular/imports/*.import.json` и `*.nodes.import.json`
5. Проверка целостности: `node-red/modular/validation.json`

Команда пересборки:

```bash
npm run nodered:modular:build
```

---

## Файлы для импорта

> Импортировать через Node-RED UI: Меню → Import → вставить содержимое файла

### Актуальные объединённые потоки (накопительные версии)

| Файл | Что включает |
|------|-------------|
| `ЛК03_03_26.with_games.json` | Базовый поток + игры |
| `ЛК03_03_26.with_games_chat.json` | + чат в играх |
| `ЛК03_03_26.with_games_chat_results.json` | + результаты матчей |
| `ЛК03_03_26.with_games_chat_results_communities.json` | + сообщества |
| `ЛК03_03_26.with_games_chat_results_communities_support.json` | + поддержка + MAX (полный) |

**Рекомендуется:** импортировать последний файл из списка — он включает всё.

### Отдельные модульные потоки (для точечных обновлений)

| Файл | Назначение |
|------|-----------|
| `node-red/modular/imports/lk_games.import.json` | Рекомендуемый tab+nodes import для LK Games, включая result lifecycle |
| `node-red/modular/imports/lk_games.nodes.import.json` | Рекомендуемый nodes-only import для точечного обновления LK Games на `147` |
| `lk_games_nodes_import.json` | Legacy import игровых нод |
| `lk_game_chat_nodes_import.json` | Legacy import чата игр |
| `lk_game_results_nodes_import.json` | Legacy import result-контура; не использовать вместо modular `lk_games*.import.json` |
| `lk_communities_nodes_import.json` | Legacy import сообществ |
| `lk_support_dialog_nodes_import.json` | Legacy import поддержки |
| `lk_max_webhook_nodes_import.json` | Legacy import MAX-бота + роутера |
| `поток-lk.mongodb4.json` | MongoDB трансформации |

### Исторические fix-файлы (архив, не импортировать повторно)
`node-red.communities.fix-*.json`, `node-red.games.live-ratings-*.json`, `node-red.results.grade-threshold-fix-*.json`, `node-red.communities.admin-tools-*.json`

---

## Структура функций по модулям

### 📁 `scripts/nodered_games_nodes/`
| Файл | Назначение |
|------|-----------|
| `fn_list_query.js` | Формирование запроса списка игр |
| `fn_list_normalize.js` | Нормализация ответа со списком |
| `fn_get_by_id_query.js` | Запрос игры по ID |
| `fn_get_by_id_resp.js` | Ответ на запрос игры |
| `fn_create.js` | Создание новой игры |
| `fn_patch.js` | Изменение игры (join/leave/update) |
| `fn_live_ratings_*.js` | 6 файлов для live-рейтингов (авторизация, запрос, парсинг, кэш) |

### 📁 `scripts/nodered_chat_nodes/`
| Файл | Назначение |
|------|-----------|
| `fn_chat_get_*.js` | Получение сообщений чата |
| `fn_chat_post_*.js` | Отправка нового сообщения |
| `fn_chat_read_*.js` | Отметка сообщений прочитанными |
| `fn_chat_list_*.js` | Список чатов |

### 📁 `scripts/nodered_max_nodes/`
| Файл | Назначение |
|------|-----------|
| `fn_max_webhook_prepare.js` | Обработка входящего MAX-webhook |
| `fn_max_support_route.js` | Маршрутизация по состоянию клиента |
| `fn_max_client_lookup_prepare.js` | Поиск клиента по телефону/MAX-ID |
| `fn_max_outbox_pull_*.js` | Извлечение очереди исходящих ответов |
| `fn_max_outbox_dispatch_prepare.js` | Подготовка отправки в MAX |
| `fn_max_outbox_ack_prepare.js` | Подтверждение доставки |

---

## API эндпоинты (SERV2 / support)

Для `GET /lk/communities?view=summary` и подготовки исправления MongoDB-проекции
см. [Community SUMMARY MongoDB projection](NODERED_COMMUNITY_SUMMARY_PROJECTION.md).

### Игры
- `GET /api/games` — список игр
- `GET /api/games/:id` — игра по ID
- `POST /api/games` — создать игру
- `PATCH /api/games/:id` — обновить (join/leave)
- `GET /api/games/:id/ratings` — live-рейтинги
- `POST /api/games/:id/result` — записать результат

### Рейтинг сообщества

- `GET /lk/communities/:communityId/rating` — полный подготовленный рейтинг сообщества.
- `GET /lk/communities/:communityId/players/:playerId/rating` — минимальный рейтинг одного текущего участника по точным ID сообщества и игрока; public alias без `/lk` имеет тот же контракт.
- Endpoint одного игрока читает только `community_rating_snapshots`, не сопоставляет телефон/имя и не возвращает имя, телефон или аватар. Отсутствующий/stale snapshot завершается fail-closed `503`.
- Source functions: `scripts/nodered_community_player_rating_nodes/`; guarded patch: `scripts/patch_nodered_community_player_rating_flow.mjs`.

### Собственный допуск к выставочному EVENT Jump (source candidate)

- `GET /lk/communities/:communityId/event-admission` — только текущий verified actor; query-параметры идентичности запрещены. Читает один `lk_communities`, возвращает собственный membership/current-registration, activation/policy binding и notice, но не ФИО/компанию/email участника или массив анкет.
- Source: `scripts/lib/eventJumpAdmission.mjs`; opt-in builder: `scripts/patch_live_community_types.mjs --event-admission`. Ноды `community-event-admission-v1-*` используют общий verified-actor auth subflow; Mongo только `find`, неизвестный graph drift отклоняется. Это не deploy/import approval.
- Отдельный пятижизненный backend использует `/jump-exhibition-api/` и `JUMP_EVENT_BINDING`; командный `/jump-live-api/` не перенастраивается. Активация и границы evidence: `docs/event-community-launch-preparation.md`.
- `Apply community join` / `Apply invite join` (`scripts/lib/eventCommunity.mjs`, guard V4): по новому решению владельца от 10 ноября точное выставочное сообщество принимает вступление с обязательной анкетой в любое время. Notice и форма подтверждают `retentionMode:submitted-year-v1`; срок анкеты — календарный год от серверного `registeredAt`, без продления при обычных визитах. Даты игры и поведение остальных EVENT не меняются. Известные V1/V2/V3 блоки обновляются по точным bytes; неизвестный/изменённый guard отклоняется.
- `community-exhibition-retention-v1-*` (`scripts/lib/exhibitionRegistrationRetention.mjs`): отдельный opt-in `--event-admission --event-retention` в существующем builder. Внутренний startup/hourly inject, metadata-only `find` через canonical admission client, CAS `$pull` истёкших анкет и свежий readback; без HTTP endpoint, контактов/идентификаторов в audit или PII backup. Не трогает membership, другие сообщества или файловые игровые receipts. Source/LOCAL doubles не означают установленный worker или реальное удаление.

### Сообщества публикации турнира

- `GET /lk/tournaments/americano/history?tournamentId=<id>` возвращает `publishedCommunities`, `ratingCommunityId` и `ratingCommunityStatus` из активных точных публикаций `lk_community_feed`.
- Команда `POST /lk/tournaments/broadcast/start` передаёт приставке `community_id`, `rating_community_id` и `published_communities`, если публикации существуют; без публикаций сохраняется старый request body.
- Несколько публикаций без единственного `RATING_PRIMARY` дают `ratingCommunityId=null` и статус `AMBIGUOUS`.
- Source functions: `scripts/nodered_tournament_community_nodes/`; guarded source-first patch: `scripts/patch_live_tournament_community_context.mjs`.

### Атомарная запись по абонементу

- `POST /lk/subscription-bookings` — единая серверная точка дневного claim. Для `action=book` обязательны Bearer, стабильный non-secret `operationId`, `exerciseId` и точный `clientSubscriptionId`; для `action=release` — Bearer, отдельный стабильный `operationId` и точный `bookingId` подтверждённо отменённой записи.
- Кандидат для подтверждения групповых тренировок в `lk_subscription_booking_router_20260804` собирает `scripts/patch_nodered_group_training_readback.mjs` из проверенного графа 147 и `scripts/nodered_group_training_readback_nodes/readback.js`. После принятого запроса с correlationId без bookingId и полного списка без целевого занятия предусмотрен один дополнительный GET через 1500 мс с тайм-аутом 3000 мс. Если HTTP-узел не возвращает сообщение, через 3500 мс после отправки повторного GET клиент получает 202. Поздний ответ отбрасывается до обновления операции. Подтверждение требует единственной активной записи и изменения исходной ожидающей операции. При неоднозначности сохраняется 202. Повторного создания, обработки старых заявок и изменения турнирного допуска нет.
- Для локальной проверки передать путь к приватному `input/source.flow.json` в `LK_GROUP_TRAINING_READBACK_FLOW` и выполнить `node --test scripts/tests/groupTrainingReadback.test.mjs`. Функция `composeGroupTrainingReadback` возвращает байты кандидата и контракт полного графа. Хранить их вне Git. Отдельный импорт вкладки не предусмотрен. Для установки требуется профиль воркера `--group-training-147`. Перед заменой обработчика в обе стороны дождаться завершения запросов, включая ожидание повторного чтения. Старый граф не принимает шаг `group_confirmation_retry`.
- `OPTIONS /lk/subscription-bookings` — CORS preflight для `Authorization` и `Content-Type`. Browser-клиенты передают `operationId` query-параметром, потому что текущий nginx CORS allowlist не пропускает отдельный idempotency header.
- Split create/join сохраняют прежние публичные маршруты `/lk/games/split/create` и `/lk/games/:gameId/split/join`, но subscription-ветка внутри `Route Viva split payment` уходит в тот же атомарный контур.
- Повторная запись по абонементу после просроченной доплаты за игру проходит через `Route atomic subscription booking` (`lk_subscription_booking_router_20260804`). После выхода игрока ЛК1 сначала читает связанную завершённую операцию в `lk_game_leave_operations` по точному ключу. Затем ЛК1 сверяет просроченную неоплаченную транзакцию и отменённую бронь в Viva, повторно читает транзакцию и сохраняет подтверждение в исходной операции. Ответ `SUBSCRIPTION_BOOKING_RELEASED` разрешает явный повтор с новым `operationId`. Цена и вместимость проверяются на новой попытке. При платеже, неполной сверке или конфликте сохранения сервер оставляет попытку в `PENDING_CONFIRMATION`.
- Исходник сверки находится в `scripts/nodered_lk1_hub_nodes/game_expired_checkout_rejoin.js`. `scripts/prepare_lk1_game_expired_checkout_rejoin.mjs` собирает кандидат и контракт на проверенном исходнике. Если общий маршрутизатор уже использует свой восьмой выход для чтения продукта, кандидат добавляет отдельные узлы чтения журнала выхода и обработки ошибки. Перед установкой требуется проверить актуальный граф, обновить привязки зависимых воркеров к SHA шлюза при необходимости и подтвердить повторную запись после обновления. Сигнал остановки — неверная цена, невозможность повторной записи после успешной сверки или неподтверждённое состояние платежа. Откат использует проверенный исходный граф и его привязки.
- Split create всегда получает pricing policy из CUP по точным дате/станции/корту до provider mutation, включая оплату организатора абонементом. Для subscription-created игры join повторяет exact CUP lookup вместо доверия сохранённой/browser-сумме; legacy запись без snapshot получает промо только при совпадении её сохранённых location/date с текущим выбранным CUP campaign.
- Если legacy split-запись потеряла и `selectedPaymentMode`, и snapshot тарифа, zero-amount организатора сам по себе не даёт промо. Join сначала подтверждает exact organizer booking у Viva: тот же exercise, `paymentType=SUBSCRIPTION`, точный `clientSubscriptionId`, `isCancelled=false` и `cancelled=false`; только затем перечитывает CUP campaign. Неоднозначность или provider outage завершаются fail-closed до создания новой транзакции.
- Точечно восстановленная one-time игра без snapshot тарифа входит в recovery только с exact маркером `missing_lk_record_after_successful_split_create/direct_guarded_mongo_upsert`, совпадающими paid-amount в game/organizer payment, одним organizer booking и точным organizer client. Затем server read-only подтверждает у Viva активный `ON_PLACE` booking и ровно одну `PAID` transaction с теми же booking/client/date/amount; только после этого перечитывается текущая exact CUP policy. Любое отсутствие или несовпадение evidence блокирует join до новой provider mutation.
- One-time split требует пользовательский Bearer и server-side проверку точного тарифа до Viva mutation: Admin API подтверждает `stationId/roomId`, End User API подтверждает допустимые `masterServiceId/subServiceIds` для станции и возвращает цену по точным `station + room + date/time`. Обычная доля равна этой цене, делённой на серверный `shareCount`; `available product cost`, browser `totalAmount` и browser `shareAmount` не являются pricing authority.
- Payment URL для one-time split возвращается только при явном совпадении Viva `toPay/toPayMinor` с canonical `shareAmountMinor`. Если create-response содержит URL и transaction ID, но не сумму, router сначала делает read-back exact transaction; несовпадение или отсутствие суммы даёт `409 SPLIT_PROVIDER_AMOUNT_MISMATCH` без выдачи URL.
- Split create/join и cleanup получают form-urlencoded token request body только из env `VIVACRM_TOKEN_REQUEST_BODY` либо из защищённого Node-RED global context `vivacrm_token_request_body`. Inline fallback отсутствует: при пропущенной конфигурации новые операции отвечают `503 VIVA_TOKEN_CONFIG_MISSING`, а cleanup фиксирует fail-closed provider error. Значение нельзя хранить в flow/source/export или выводить в логи; действующие credentials после удаления legacy-литералов подлежат отдельной ротации до deploy.
- Canonical payment confirmation для one-time требует точный Viva status `PAID` и совпадение transaction, booking, exercise и телефона игрока. Subscription confirmation требует точные booking/exercise/client, `paymentType=SUBSCRIPTION` и явные `isCancelled=false`, `cancelled=false`; отсутствие этих boolean-полей не считается успехом.
- Subscription-режим split create/join обязан передавать точный `clientSubscriptionId`, выбранный пользователем. При отсутствии id prepare-ноды отвечают `400 SUBSCRIPTION_SELECTION_REQUIRED`; если доступный Viva product не совпадает с выбранным id, router отвечает `409` и не переключается на другой абонемент или one-time оплату.
- Split payment statuses `LEFT`, `REMOVED_*` и `RELEASED` не удерживают место, не дают active-membership и не блокируют повторное присоединение. Успешный split leave в одном Mongo CAS переводит точную payment generation в `LEFT`, удаляет активные roster/waitlist aliases и делает `$unset` устаревшего `resultRosterSnapshot`; следующий result-session строит snapshot заново из актуального состава.
- `clientId`, телефон, дата, категория и название абонемента из тела запроса не являются доверенными. Сервер получает actor через `GET /end-user/api/v1/iSkq6G/profile`, упражнение — через Viva по `exerciseId`, а выбранный `clientSubscriptionId` обязан присутствовать в `availableClientSubscriptions` этого упражнения. При необходимости название плана разрешается через server-side SERV2 lookup по проверенному телефону.
- Проверка лимита fail-closed объединяет активные записи и history. Поддерживаются nested End User payload и flat Admin payload, включая `exerciseDate`, `exerciseDirection` и `exerciseType`. Отмена/refund освобождают дату; разные точные `clientSubscriptionId` независимы. Release не доверяет присланным exercise/subscription/date: он извлекает их из exact cancelled `bookingId` в actor-scoped Viva history и отказывает, пока запись остаётся активной.
- Зависший claim не освобождается request-путём: и release по отмене, и сверка просроченного `PENDING_CONFIRMATION` требуют нового запроса по тому же экземпляру абонемента. Поэтому поверх рантайма работает reconciler `npm run subscriptions:reconcile-hung-claims`: по TTL (`pendingUntil`/`leaseUntil`, иначе `updatedAt + --ttl-minutes`) он переводит не связанный с активной записью провайдера claim в `RELEASED` через compare-and-swap и только после полного readback Viva. Правила, причины отказа и порядок запуска: `docs/HUNG_SUBSCRIPTION_CLAIM_RECONCILE_20260912.md`.
- Атомарный ключ Mongo для общего лимита с `2026-08-01`: `_id = tenantKey + clientSubscriptionId + YYYY-MM-DD`, коллекция `lk_subscription_daily_booking_ops`. До этой даты ключ дополнительно содержит категорию, сохраняя прежний отдельный лимит; для абонементов вне дневной политики (например, `Энергия 5`) claim ограничен конкретным `exerciseId`. Состояния: `PREPARED -> PENDING_CONFIRMATION -> CONFIRMED|FAILED|RELEASED`; создание игры использует дополнительные `PRECREATE_RESERVED -> PRECREATE_ATTEMPTING`, а после принятого CREATE неполная повторная проверка закрепляется как `PRECREATE_RECONCILIATION_REQUIRED` — entitlement и созданная игра не освобождаются ни по TTL, ни при competing retry. До CREATE операция сохраняет точный recovery target (`actor/subscription/policy/station/room/category/type/start/duration/date`). Если CREATE был принят, но его id не закрепился в Mongo, только повтор того же `operationId` выполняет actor-scoped read-only lookup; ровно одно полное совпадение связывается с entitlement через CAS и продолжает booking без второго CREATE, а ноль, несколько или неполные совпадения остаются `202` без release/DELETE/provider write. Mongo ACK принимается только как точный плоский ответ драйвера без upsert. До upstream POST операция обязательно сохраняется как `PENDING_CONFIRMATION`; release точной отменённой записи переводит также delayed `PENDING_CONFIRMATION` в `RELEASED` и сохраняет `releasedBookingIds` для идемпотентности повторов.
- Дневной claim считается по событию: split на 90/120 минут сохраняет прежний серверный `count=2` для фактического списания Viva, но занимает один ключ даты и не разрешает второе событие в тот же день.
- Tournament/group вызывают Viva Admin v2 с точным `clientSubscriptionId` и `customFields: []`; split сохраняет проверенный Admin v1 + server-derived `count` контракт. Service token берётся только из Node-RED context `vivacrm_access_token`. В flow/import/frontend не добавляются credentials.
- Transport timeout, 5xx или неполный readback не освобождают claim: наружу возвращается `202 PENDING_CONFIRMATION`. Повтор с тем же `operationId` сначала перечитывает Viva; другой operation не может выполнить второе списание.
- Подготовленная дельта `scripts/patch_live_tournament_capacity_refusal.mjs` сохраняет точный provider-отказ `409 CONFLICT / Нет свободных мест` как `409 CAPACITY_FULL` только для HTTP-записи на турнир, до принятой брони/денежной фазы и после строгого durable failure ACK. Она меняет только `func` узлов `lk_subscription_booking_router_20260804` и `lk_subscription_booking_finalize_20260804`, проверяет точные preimage и граф; исторические canonical sources не меняет. Источник вставок: `scripts/nodered_lk1_hub_nodes/capacity_refusal.txt`. Патчер сам ничего не применяет; перед release нужен свежий verified private workspace и отдельный guarded deploy.
- При таком отказе finalizer увеличивает существующий `lkTournamentParticipantEpochV1` для exact exercise. Форма показывает «Нет свободных мест» и перечитывает публичный состав; общий roster state обновляет участников и счётчик карточки. Уже начатый старый GET сначала завершается, затем выполняется новый. Повторный booking POST не отправляется; обычный `CONFLICT`, timeout и неизвестный результат не считаются доказательством заполнения.
- Frontend-проверка active+history оставлена только как быстрый UX precheck. Источником соблюдения правила является серверный claim, а не браузер.
- Source functions: `scripts/nodered_subscription_booking_nodes/`; guarded patch: `scripts/patch_nodered_subscription_booking_flow.mjs`; split dispatch source: `scripts/nodered_games_nodes/fn_split_router.js`.
- `fn_managed_subscription_policy_evaluate.js` — двухвыходный evaluator опубликованной managed-policy, подключённый к source-driven `/lk/subscription-bookings` candidate. Он принимает только server-resolved target, exact policy/instance version и authoritative usage snapshot; output 1 означает eligibility, output 2 — fail-closed blocker. После атомарного preaccept gateway повторно читает exact Viva exercise/ownership, затем для managed-планов повторно читает CUP runtime context и запускает evaluator непосредственно перед Viva booking POST.
- Generic `PATCH /lk/games/:gameId` и `/lk/games/records/:gameId` безусловно отклоняют browser-owned `participants`/`waitlist` с `GAME_ROSTER_COMMAND_REQUIRED`; roster изменяется только через canonical command/split boundaries.
- Managed annual status остаётся read-only, а purchase fail closed с `MANAGED_SUBSCRIPTION_SALE_READINESS_UNAVAILABLE`, пока нет authoritative sale-to-current-instance binding. Legacy-команда `prepare_tournament_subscription_sales_candidate.mjs` выведена из эксплуатации: после проверки provenance она всегда завершается fail closed без записи candidate и указывает на atomic replacement `prepare_piter_atomic_sales_candidate.mjs`. Повторное включение требует отдельного exact candidate binding и review; unified `BOUND` не разблокирует этот function-only builder. Обнаруженный live-дубликат `Media2` сейчас disabled и не является активным route.
- С 2026-09-03 `friendship` и `ra` используют новые независимые inventory
  `ab_leto_2026_150_v2_<counterKey>` с launch pool 150; старые продажи не входят в
  новые остатки. `network_friendship` сохраняет inventory `network_friendship_12m_2026_v1`
  и общий остаток, но status ограничивает видимое окно 10 продажами за календарный
  день `Europe/Moscow`; managed annual purchase остаётся fail closed. Новая схема
  включается только при exact boolean global flag
  `summer_subscription_ab_leto_20260903_release_enabled=true`; без него runtime
  сохраняет предыдущие inventory и лимиты.
- Реферальная атрибуция и шесть credential source-файлов ранее выпускались двухфазным `nodered:referral-attribution:audit` → reviewed contract SHA → `nodered:referral-attribution:candidate`. После перехода Piter sales на атомарный граф этот function-only candidate имеет состояние `UNBOUND_AFTER_PITER_ATOMIC_SALES`: audit и builder завершаются fail closed без артефактов. Повторное использование требует отдельного exact-graph rebind и review; обновление закреплённых SHA без графового контракта запрещено.
- Контракт evaluator и обязательный порядок будущего подключения описаны в `docs/MANAGED_SUBSCRIPTION_RUNTIME_CONTRACT.md`. Для явно managed Viva product отсутствие опубликованной policy в будущем должно блокировать действие, а не откатываться к hardcoded plan-name логике.
- PITER managed enforcement дополнительно требует server-owned `purchaseDate` выбранного `availableClientSubscriptions` не раньше `2026-09-01` в `Europe/Moscow`. Валидная более старая дата остаётся в Friendship compatibility path; для allowlisted exact PITER missing, invalid или conflicting дата завершается `409 SUBSCRIPTION_PURCHASE_DATE_UNRESOLVED`, а на recheck переводит операцию в `operation_fail` до Viva write. Browser date не участвует, а дата и cutoff eligibility повторно проверяются перед Viva write.
- Focused candidate для явного выбора split-абонемента строится только из закреплённого свежего live-147 snapshot через `scripts/patch_live_split_subscription_selection.mjs`. Он меняет только function bodies `Prepare split game payment`, `Prepare split join payment` и `Route Viva split payment`, сохраняет граф/маршруты и не деплоит candidate.
- Focused candidate для invalidation stale roster snapshot после split leave строится через `scripts/patch_live_split_leave_projection_consistency.mjs`. Он меняет только `Build split leave game CAS`, сохраняет граф/маршруты и не деплоит candidate.
- Патчер принимает только отдельный свежий live-147 snapshot с корректным `source.flow.meta.json`, проверяет origin/SHA/свежесть до 30 минут и один из двух точных preimage функции `Route Viva split payment`: исходный до gateway либо уже управляемый gateway. Он пишет новый candidate, но не изменяет source snapshot и не деплоит его.

### «Дружба 2.0»: бесплатное «Время на друзей (особый)» и независимые preview-варианты

Правило продукта `6b98e7e3-5bd3-4e94-9dc3-7723ea52513e` покрывает направления Viva
`5278` и `5280` первым бесплатным событием даты. Сохраняются остаток посещений,
лимит 8 активных записей и одно посещение на московскую дату по всем категориям.
Остальные турнирные направления сохраняют скидку по тарифу.

Резидентство поддерживает турнирную скидку 50% через явное правило `TOURNAMENT` /
`BOOK_TOURNAMENT` опубликованной политики CUP и capability contract v2 (digest
`sha256:63be8d476b73583c8b80f55cf7016abe571a2b8159dbb7e8db2f07010f614104`).
Старый v1 остаётся неизменным: игры 30%, групповые тренировки 50%; турнир без нового
правила не допускается. Льготы не дают бесплатных минут или посещений. Preview
`POST /lk/subscriptions/game-price-preview` изолирует ошибку refresh/proof: ошибка одного подтверждённого экземпляра резидентства даёт ему `UNAVAILABLE`,
сохраняя расчёт остальных абонементов. Ошибки общей авторизации, ownership, тарифов,
истории и общий deadline остаются отказами всего запроса. Write-путь резидентства
по-прежнему требует свежий валидный контекст перед provider-действием.

Для запроса групповой тренировки без явного списка абонементов
`scripts/patch_live_residency_group_quote_discovery.mjs` добавляет к подбору
собственную подписку Viva в состоянии `NEW` без даты активации, если все
доступные идентификаторы продукта указывают на точное резидентство. Цена
появляется только после проверки права ЦУП. При отказе ЦУП подписка получает
`UNAVAILABLE`. Патчер меняет только `func` узла
`lk_subscription_price_preview_20260908_router` и проверяет точный
предыдущий граф и тело функции. Для установки нужны согласованные пины
загрузчика и worker отмен, а также штатный обратный переход по контракту графа.

### Оплаченное резидентство NEW при записи на групповую тренировку

Владелец — ЛК1, обработчик `POST /lk/subscription-bookings`. Для групповой
тренировки с оплаченным резидентством Viva может ещё не вернуть даты активации
и окончания. Обработчик сверяет владельца и экземпляр при расчёте и перед
созданием брони. Срок из ЦУП должен покрывать всю тренировку. При тарифе
5 500 ₽ ожидаемая цена со скидкой составляет 2 750 ₽ без списания посещения.
Несовпадение цены, смена права, возврат или заморозка блокируют отправку.

`scripts/patch_nodered_residency_paid_group.mjs --workspace <workspace> --output-dir <new-dir>`
проверяет исходный граф и меняет только `func` узла
`lk_subscription_booking_router_20260804`. Файлы `candidate.json` и `contract.json`
остаются вне Git. Импортов и экспорта модулей нет. Для локальной проверки
задать `RESIDENCY_PAID_GROUP_FIXTURE` равным пути к исходному `input/source.flow.json`
и запустить `node --test scripts/tests/residencyBooking.test.mjs`.
Тест перехватывает запрос создания брони до отправки. При расхождении графа,
цены или проверок отложить установку. Для выпуска потребуются согласованные
версии загрузчика и воркера отмен, для отката — обратный переход по контракту
полного графа. Откат не отменяет созданные брони и платежи.

Подготовка кандидата: `scripts/patch_live_friendship_special_residency_preview.mjs`
принимает свежий приватный verified workspace и меняет только `func` узлов
`lk_subscription_booking_router_20260804`, `lk_subscription_price_preview_20260908_router`,
`lk_subscription_managed_policy_20260820`, `lk_subscription_price_preview_20260908_evaluate`.
В обоих evaluator обновляется только встроенный validator capability; scope таблица
«Дружбы» меняется только в gateway и preview.
Точные whole-flow/function preimages и graph contract защищают от дрейфа. Кандидат
и contract хранятся вне всех Git worktree; скрипт не импортирует flow и не деплоит.
При реальном применении нужны отдельное разрешение, повторная проверка live preimage,
обновление согласованных pins зависимых worker и предусмотренный guarded recovery.

Владелец — LK1 subscription gateway; аудитория — владельцы указанного продукта и
смешанных абонементов. Проверяемый результат — нулевая цена нового покрытого события
и независимые preview-варианты. Stop signal — drift источника, графа или нарушенные
негативные проверки; stop method — не применять кандидат. Уже созданные paid checkout
не перепрайсиваются: для прежних `CONFIRMED` операций сначала нужна отдельная сверка
provider/payment state. Откат к прежнему reviewed flow не отменяет сделанных записей.

Порядок активации резидентства: совместимые CUP readers и четыре LK функции, затем
проверка аутентификации refresh без ослабления проверки интеграционного токена, затем
отдельно разрешённая публикация политики v2 с reviewed canonical tournament IDs.
Привязанные к v1 экземпляры не переходят на v2 автоматически: нужна отдельная
согласованная операция. После публикации v2 rollback должен сохранять v2 readers;
отключение новых admission безопаснее возврата несовместимого reader. Изменение
source не исправляет само по себе боевую конфигурационную причину HTTP 401.

### Чат
- `GET /api/game-chat/:gameId` — список чатов
- `GET /api/game-chat/:gameId/messages` — сообщения
- `POST /api/game-chat/:gameId/messages` — отправить
- `POST /api/game-chat/:gameId/read` — отметить прочитанными

### Поддержка (Support)
- `GET /api/support/clients/resolve` — найти клиента
- `GET /api/support/connectors` — список коннекторов
- `GET /api/support/connectors/:connector/stations/:stationId/dialogs` — диалоги станции
- `GET /api/support/dialogs/:id/messages` — история диалога
- `POST /api/support/dialogs/events` — записать событие (входящее/исходящее)
- `POST /api/support/dialogs/:id/reply` — ответ администратора
- `GET /api/support/analytics/daily` — дневная аналитика
- `GET /api/support/outbox/pull?connector=MAX_BOT` — очередь для MAX

### Push (FCM)
- `POST /lk/push/register` — зарегистрировать/обновить device token
- `POST /lk/push/unregister` — деактивировать token при logout
- `POST /lk/push/admin/send` — отправить push из ЦУП по токену/фильтрам

### Журнал согласий авторизации

- `POST /lk/analytics/auth-consents` — идемпотентно зафиксировать принятие текущего набора документов после авторизации.
- `OPTIONS /lk/analytics/auth-consents` — CORS preflight.
- Bearer-токен проверяется через Keycloak `clients/userinfo`; `subject`, телефон и client ID из тела запроса не принимаются.
- Коллекция: `lk_auth_consents`; immutable `_id = tenant + lossless encoded verified subject + documentSetVersion`.
- Текущая внутренняя версия набора документов: `2026-07-14`.
- До записи проверяются `sub`, client `widget` и tenant `iSkq6G`: bearer проходит `clients/userinfo`, а client/tenant берутся только из проверенного token context/userinfo, не из request body.
- Frontend связывает staged-запись с hash конкретного OAuth `state` или SMS-телефона, после первого неуспешного POST повторяет доставку с bounded backoff, а также на `online` и возврате вкладки.
- Source functions: `scripts/nodered_auth_consent_nodes/`; patch: `scripts/patch_nodered_auth_consents_flow.mjs`.
- Focused import генерируется как `node-red/modular/imports/lk_auth_consents.nodes.import.json` только после fresh pull live flow с `147`; default patch path fail-closed проверяет origin metadata, SHA-256 исходного flow и свежесть pull не более 30 минут.

### Трансляция результатов турнира

- `GET /lk/tournaments/broadcast/status?tournamentId=<id>` — запросить фактический status приставок и синхронизировать безопасное состояние трансляции.
- `POST /lk/tournaments/broadcast/start` — запустить трансляцию; body для обычной станции: `{ "tournamentId": "...", "stationId": "..." }`; для Сколково, Нагатинской и Питера интерфейс добавляет `"target": "right_arena" | "left_arena" | "both"`. Для старого интерфейса Питера сервер сопоставляет одиночную привязку с тем же UUID в паре экранов, если оба значения настроены.
- `POST /lk/tournaments/broadcast/stop` — остановить ранее сохранённые active targets; body: `{ "tournamentId": "...", "stationId": "..." }`, новый выбор target не принимается.
- `OPTIONS /lk/tournaments/broadcast/:action` — CORS preflight для status/start/stop.
- Пользовательский Bearer проверяется через Viva `GET /end-user/api/v1/iSkq6G/profile`. После этого сервер проверяет право `Проводит турниры` либо совпадение с organizer сохранённого турнира.
- `boxId` не принимается от frontend. Он разрешается по каноническому `stationId` из server-side проекции настроек станций ЦУП (`CUP_STATION_SETTINGS_JSON`): legacy-поле `tournamentBroadcastBoxId` для одной приставки или `tournamentBroadcastTargets.right_arena/left_arena` для Сколково, Нагатинской и Питера.
- Multi-screen target разрешён только для точных station ID: Сколково `0d5504f6-ea6f-44bb-a9e4-947faf0273ab`, Нагатинская `6b2d7e60-caff-4b22-89f6-6f19d7d311ab`, Питер `1ea77cbf-bc36-49a1-96d6-f35c216a409b`. Имя станции и `stationId` из request body не дают право включить этот режим. Терехово остаётся legacy single-screen станцией.
- Повторный start при сохранённой активной multi-screen трансляции отклоняется: fresh transition возвращает `BROADCAST_OPERATION_IN_PROGRESS`, остальное active state — `BROADCAST_ALREADY_ACTIVE`; перед выбором другого target требуется штатный stop.
- Внешний Bearer хранится только в `TOURNAMENT_BROADCAST_BEARER_TOKEN`; frontend его не получает.
- Внешний API задаётся через `TOURNAMENT_BROADCAST_API_BASE_URL`. Node-RED вызывает `POST /integrations/v1/devices/{box_id}/tournament/start|stop` и `GET /integrations/v1/devices/{box_id}/status`. Status считается активным только при `online=true`, `tournament_active=true` и точном совпадении `tournament_id` с текущим Viva ID.
- Для `both` server-side proxy отправляет две команды, агрегирует ответы и только затем обновляет `tournaments.params.broadcast`. При частичном start выполняется компенсирующий stop уже запущенной приставки; если компенсация или stop частично не удались, сохраняются `status=partial` и только безопасные `activeTargets`, чтобы следующий stop мог завершить очистку.
- Перед multi-screen start выполняется атомарный Mongo claim: `active=true`, `status=starting`, intended `activeTargets` и 60-секундный recovery lease. Device fan-out начинается только после `acknowledged=true`, `matched=1`, `modified=1`; финальная запись использует CAS. Fresh `starting` блокирует start/stop с `409 BROADCAST_OPERATION_IN_PROGRESS`, а после lease stop восстанавливает все intended targets.
- Каждая исходящая device-команда явно несёт runtime-поле `msg.requestTimeout=20000`; конфигурационное поле HTTP Request node оставлено только как дополнительная документация и не считается источником таймаута. Join ограничен 25 секундами. Любой неполный multi-screen start, включая transport timeout, запускает compensating stop для всех intended targets; claim очищается только после подтверждённой компенсации и Mongo CAS.
- HTTP 200 возвращается только после Mongo `updateOne` с явным `acknowledged=true` и положительным matched/modified evidence. Тексты ошибок device API не проксируются в браузер: наружу возвращаются только фиксированные безопасные сообщения.
- Source functions: `scripts/nodered_tournament_broadcast_nodes/`; patch: `scripts/patch_nodered_tournament_broadcast_flow.mjs`; focused import: `node-red/modular/imports/lk_tournament_broadcast.nodes.import.json`.

---

## MAX-бот — схема работы

```
MAX webhook (входящий)
    │
    ▼
fn_max_webhook_prepare.js
    │  msg.maxUpdate = { userId, phone, text, type }
    ▼
fn_max_client_lookup_prepare.js
    │  GET /api/support/clients/resolve?maxId=...
    ▼
fn_max_support_route.js
    │  Состояния: NEW → UNVERIFIED → VERIFIED → STATION_SELECTED
    │  Действия:
    │  ├── /start → отправить кнопку "Поделиться контактом"
    │  ├── contact → нормализация, resolve клиента, переход в VERIFIED
    │  ├── VERIFIED без станции → запросить выбор станции
    │  ├── station_selected → переключить диалог, сохранить историю
    │  └── message → POST /api/support/dialogs/events
    ▼
(каждые 5 секунд)
GET /api/support/outbox/pull?connector=MAX_BOT
    │
    ▼
fn_max_outbox_dispatch_prepare.js → отправить в MAX API
    │
    ▼
fn_max_outbox_ack_prepare.js → подтвердить доставку
```

---

## Патч-скрипты

При обновлении исходников в `scripts/nodered_*_nodes/` нужно пересобрать flow-файлы. Для live-совместимого LK Games/result контура сначала pull с `147`, затем patch, потом build/validate:

```bash
node scripts/patch_nodered_games_flow.mjs
node scripts/patch_nodered_chat_flow.mjs
node scripts/patch_nodered_results_flow.mjs
node scripts/patch_nodered_communities_flow.mjs
node scripts/patch_nodered_support_flow.mjs
node scripts/patch_nodered_max_flow.mjs
```

Скрипт берёт содержимое JS-файлов и вставляет их в соответствующие function-ноды в JSON-потоке.

Для актуального пути релиза `147` см. `docs/NODERED_MODULAR_WORKFLOW.md`: каноничный import для LK Games теперь находится в `node-red/modular/imports/lk_games.import.json` и `lk_games.nodes.import.json`.

Общий server-side `User-Agent` для Viva строится отдельным guarded-патчером
`scripts/patch_live_viva_user_agent.mjs` только из свежего verified live-147
workspace. Он меняет исключительно configured headers HTTP Request-узлов и не
импортирует candidate. Контракт и проверки описаны в `docs/VIVA_USER_AGENT.md`.

## Legacy game command transaction prerequisite

The source-only prerequisite for future LK2-to-legacy commands is documented in
`ADR_LEGACY_GAME_COMMAND_TRANSACTION_PREREQUISITES.md`. It adds no HTTP endpoint.
The config node type `padlhub-legacy-game-command-store` exposes a server-side
transaction service to a future custom node and reads its Mongo URI from server-only
environment injection. Revision writer inventory and migration/runbook details are in
`LEGACY_GAME_COMMAND_MIGRATIONS.md`. Result submission uses a mandatory canonical
idempotency key with a collision-free tenant-qualified durable identity and
primary/majority read-back. Result lifecycle side effects are asynchronous: the durable
transition returns `202`, while rating/event/Viva sinks are driven by the versioned
outbox and exact tenant/result/revision contracts.

### Статус оплаты двухчасового турнира по «Дружбе 2.0»

`POST /lk/subscription-bookings` с `action: "tournament-payment-status"`,
`exerciseId` и `bookingId` читает статус после проверки профиля Viva. Действие выполняет
только чтение MongoDB и GET существующей брони и счёта в Viva. Поиск привязан к владельцу,
турниру, точной брони и подтверждённой операции «Дружбы 2.0» со скидкой. Ссылку можно
вернуть только по действующему исходному счёту. Просроченный или отклонённый счёт
сохраняет статус `PAYMENT_PENDING` без ссылки. Отменённая бронь возвращает `NONE`,
сверенная оплата возвращает `REGISTERED`. Для других операций ответ `NOT_APPLICABLE`.

В подготовленном кандидате меняются тела двух function nodes существующего маршрута.
Для релиза сначала подготовить и проверить backend по свежему снимку 147 с помощью
`scripts/prepare_friendship2_tournament_payment_status_release.mjs`, затем выпустить
`tournament-signup.js`.

### Турниры ВСК по «Дружбе.ВСК»

Для подписки `94e32355-1c69-462b-9f2a-77f2817cb24c` на турнир Viva
с направлением `6977` и типом `2349` предпросмотр предлагает 0 ₽.
Серверная запись использует один визит этого абонемента через Viva
`paymentType: SUBSCRIPTION`. Счёт и ссылка на оплату не создаются.
Если посещений нет, дневной визит уже использован или достигнут лимит
активных броней по подписке, этот способ записи недоступен.
Прежние операции с доплатой остаются в журнале для сверки. Повтор старой
операции не возобновляет оплату, а проверенный путь повторной записи
после подтверждённой отмены сохраняется.

`scripts/prepare_vsk_tournament_visit.mjs` принимает проверенный SHA-256
свежего дискового потока 147 и пишет новый кандидат в приватный файл вне Git.
Затрагиваются только тела функций:

- `POST /lk/subscriptions/game-price-preview` — router
  `lk_subscription_price_preview_20260908_router` и evaluator
  `lk_subscription_price_preview_20260908_evaluate`.
- `POST /lk/subscription-bookings` — routers
  `lk_subscription_booking_router_20260804`, `6cffa6278ef875e4` и evaluators
  `lk_subscription_managed_policy_20260820`, `34e66e06d53503bb`.

Для прогона на копии текущего потока задать
`VSK_TOURNAMENT_VISIT_FLOW_FIXTURE=/absolute/private/source.flow.json` и запустить
`node --test scripts/tests/vskTournamentVisit.test.mjs`. Тест подставляет
ответы MongoDB и Viva и не отправляет запросы. Подготовка кандидата не импортирует
поток и не изменяет ранее созданные счета и брони.

## LK1 subscription preview usage reads (#117)

The LK1 team owns the read-only POST /lk/subscriptions/game-price-preview
router change in lk_subscription_price_preview_20260908_router. An entire
ordinary group batch with no managed rules, or an existing game batch with
zero visits on every subscription, can go directly from verified catalog
to the existing tariff lookup. This saves the active and history reads and
the operations lookup. Mixed batches, Residency, missing metadata, PRO,
club training 6233, tournaments and game creation retain usage reads.
A later managed match without usage evidence stops the preview.
No cross-request reuse, checkout approval or writes are introduced.

Run node --test scripts/tests/previewUsageReads.test.mjs. For release preparation
use a fresh verified external workspace and an empty private output directory.
Run node scripts/prepare_preview_usage_release.mjs WORKSPACE OUTPUT HEAD_SHA FLOW_SHA256.
The script prepares candidate.flow.json, contract.json and report.json.
It refuses a different router generation. Check the exact graph delta, runtime,
editor and dependent worker pins separately before an authorized activation.
Stop on missing proof, changed price, duplicate debit or failed reads. Preserve
the prior graph for guarded restoration. This command never imports a flow.

### Детские абонементы в расписании ЛК1

В `POST /lk/subscription-bookings` проверка `kidsTrainingExcludesSubscription`
в `fn_subscription_booking_router.js` применяется при выборе и повторной
проверке занятия, в том числе через `gateway_hooks.js` в контуре HUB.
Для направлений 2468, 2975 и 3163 «Питер.Дети» разрешён только на станции
«Питер» при совпадении всех представленных идентификаторов станции
и единственном подходящем абонементе. «Падел.Дети» сохраняет сетевую
доступность по правилам Viva. Для направления 7260 действуют прежние
правила ПРО. При расхождении источников доступ не предоставляется.
Узел `lk_subscription_booking_router_20260804` проверяется на актуальном
графе перед отдельным согласованным выпуском. Файлы импорта и экспорта
этим изменением не создаются.

### Оплата из расписания ЛК1

`scripts/lib/scheduleCheckoutRelease.mjs` собирает точечное обновление полного графа 147.
`composeScheduleCheckout(liveBytes)` принимает проверенный снимок 5925 узлов с сетевыми
скидками «Лето». Возвращает `candidateBytes` и `contract` для закрытых внешних файлов
`candidate.flow.json` и `contract.json`. Изменяются `e656cff36a8cd210`,
`lk1_schedule_v1_verify` и `lk1_schedule_v1_ack`. Добавляются восемь узлов
`schedule_ready*`, `schedule_lookup*`, `schedule_operation*`. Сборка без записи в Git
и проверка с `LK_SCHEDULE_CHECKOUT_SNAPSHOT` описывают один и тот же исходный граф.

- `GET /lk/games/checkout/capabilities?checkoutClient=2` подтверждает версию платежа 1
  при готовности серверной учётной записи. Старым вкладкам без нового поиска счёта
  возвращается пустая версия платежа. Обновление страницы загружает новый клиент.
- `POST /lk/games/checkout/resolve` проверяет профиль, пересечение времени, бронь и счёт
  полной оплаты. Повторный поиск использует тот же идентификатор возврата. Блокировка
  одновременных проверок локальна процессу. При потере ответа нельзя повторять оплату
  вслепую. Защита действует вместе с блокировкой вкладок и отметкой в браузере.
- `POST /lk/games/drafts` и `POST /lk/games/payment/confirm` проверяют счёт и бронь
  по Viva. Доплата по абонементу требует совпадения решения и исходной операции.
  Для восстановленной доплаты без сохранённого счёта дополнительно проверяется
  единственность счёта для места. Ссылка не сохраняется в карточке. Подтверждение
  использует существующую проверку транзакции и запись по ревизии. Игры без доплаты
  не запрашивают поддержку оплачиваемого черновика. Маршруты Завидово сохранены.

Сначала устанавливается пара графа и проверяющего его worker, затем games.js.
При потере подтверждения сверять активный граф, файл, квитанцию и состояние обеих
служб до любых действий. После начала новых платежей сохранять поддержку подтверждения
ранее созданных черновиков. Не возвращать несовместимый сервер без сверки этих операций.
