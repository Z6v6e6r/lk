# Node-RED live workspace audit

## Scope

This first stabilization cohort provides a read-only workflow for inspecting
the current Node-RED flow from production. It never patches, imports, deploys,
restarts, or exports a release payload.

The only accepted live origin is:

```text
root@lk-primary-147:/root/.node-red/flows.json (SSH port 22)
```

Raw flows, generated modular flows, validation reports, and origin metadata
must stay in a new absolute workspace outside the repository. The repository
ignores `node-red/modular/` defensively, but the commands also reject any
workspace inside the repository.

## One-command read-only audit

Choose exactly one enabled source tab by its exact label or ID:

```bash
npm run nodered:modular:audit-147 -- \
  /private/tmp/lk-nodered-audit-YYYYMMDD \
  --source-tab-label "LK Tournaments"
```

or:

```bash
npm run nodered:modular:audit-147 -- \
  /private/tmp/lk-nodered-audit-YYYYMMDD \
  --source-tab-id "<exact-tab-id>"
```

The workspace must not already exist. The command:

1. copies the exact live flow over SSH without changing the server;
2. records redacted origin metadata next to the source;
3. verifies origin, SHA256, JSON shape, unique IDs, private permissions, and
   pull freshness of at most 30 minutes;
4. extracts only nodes from the selected tab without changing their bodies;
5. excludes the source tab node, all other tabs, and all config nodes;
6. validates node IDs and bodies, wires, links, and HTTP inputs;
7. atomically publishes the local `build/` directory only after validation.

Successful output contains hashes and counts only. The workspace layout is:

```text
<workspace>/                 mode 0700
  input/                     mode 0700
    source.flow.json         mode 0600
    source.flow.meta.json    mode 0600
  build/                     mode 0700
    selected-tab.nodes.json mode 0600
    validation.json          mode 0600
```

Symlink and hardlink aliases are rejected. Existing or partial build outputs
are rejected rather than overwritten.

## LK1 level onboarding across tabs

`POST /lk/onboarding/level` enters on LK Onboarding and is handled on LK Games.
The authorized FPR mirror goes back to LK Onboarding from output 3 of
`cup_level_authorize`. Node-RED 4.0.9 drops ordinary cross-tab wires when the
editor loads a graph and saves it again. Keep both crossings as reciprocal
native `link out` / `link in` pairs. An HTTP input with no outgoing connection
can leave the request pending until nginx returns 504.

Prepare the migration from a newly verified 147 snapshot with both original
connections present:

```bash
npm run nodered:modular:pull-147 -- /absolute/new/external/workspace
node scripts/prepare_lk1_level_onboarding_links.mjs /absolute/new/external/workspace
```

When the monthly Friendship promo is also in scope, use a separate fresh
workspace and pass `--with-monthly-promo` to the same command. This explicit
mode requires the original promo snapshot. It validates the three function
changes first and then adds the links in memory. Review the single resulting
contract against the original snapshot before any release. Publishing the
links first invalidates the promo source digest. Publishing the promo alone
fails the link check. If the source drifts, stop and review the new generation.
Keep the original graph and matching worker together for guarded recovery.

The private output under `level-onboarding-links/` contains the exact-graph
candidate and contract. The two existing nodes change only their wires and the
four added link nodes leave the handler bodies, authentication outputs and
HTTP route configuration intact. Reviewed-flow preflight and apply reject a
candidate that drops either link or adds another ingress to either bridge.
An editor-only deployment keeps the connections after the migration is
installed. Before any authorized apply, verify the current source hash, dry-run
the editor round trip, and bind the unpaid-cancellation worker to the exact
candidate bytes through its normal release procedure.

## Runtime hardening outside flows

MongoDB URI logging guard не является function node и не должен добавляться в
flow candidate. Его focused test и отдельный deploy выполняются командами:

```bash
npm run nodered:runtime-hardening:test
npm run nodered:runtime-hardening:install-147
```

После любого обновления зависимостей `/root/.node-red` установленный
`postinstall` повторно применяет exact guarded patch. Если upstream-модуль
изменил logging preimage, установка fail-closed завершается ошибкой.

## Reviewed-flow deploy lock and soak lease

Every invocation of `deploy_reviewed_flow_147_remote.mjs` is serialized by the
same server-side `flock`. A successful apply also leaves a protected 15-minute
lease in `/root/.node-red/.padlhub-reviewed-flow-deploy.lease.json`.

- another reviewed-flow preflight or apply fails closed while the lease is active;
- the deployment that owns the lease may still execute its exact guarded rollback;
- a successful rollback releases its own lease;
- rollback after lease expiry atomically refreshes the matching lease before
  changing the live flow;
- a failed apply releases the lease only after automatic rollback is confirmed;
- any incomplete rollback keeps the lease, preventing another restart over an
  ambiguous runtime state;
- if rollback has already restored the exact source bytes but the PM2 restart
  failed, the same guarded rollback may resume the restart under that matching
  lease; source-on-disk without the matching lease is refused fail-closed;
- an `applying` lease with both exact backups and unchanged source represents a
  pre-publication interruption: guarded rollback verifies PM2 online and
  releases the lease without rewriting the flow or restarting Node-RED;
- a legacy v1 lease never auto-expires under the v2 helper; exact guarded
  rollback migrates it to the phase-aware contract before restore/restart;
- when an expired legacy v1 lease has the exact reviewed candidate already
  active, `finalize-legacy-v1-candidate` is the only non-rollback recovery
  path. It requires frozen lease, active-flow, flow-backup and contract-backup
  SHA-256 values, revalidates the complete reviewed contract and PM2 online
  state, writes a protected receipt first, then releases only that matching
  lease. It never rewrites `flows.json` or restarts Node-RED;
- finalization is receipt-first and re-entrant: an interrupted retry may release
  the same lease against the exact receipt after revalidating the current
  candidate and stable-online PM2 state, including after a process restart;
  receipt-only retries are read-only and idempotent. A v2/live/different lease,
  source-active flow, unknown flow, artifact drift or receipt drift is refused
  fail-closed;
- every restart uses a fresh PM2 restart counter read immediately before the
  restart, and the lease is released only after source-digest and online
  read-back succeed;
- an expired lease is removed only while the global OS lock is held.

Flow and contract backups are created and fsynced before the lease is
published. Activation-aware deployments also preserve the exact candidate as a
protected durable backup. Lease creation uses a durable temporary inode plus atomic
no-clobber link publication; an interrupted second-link cleanup is recovered
under the global lock without accepting partial final bytes. Lease
creation/refresh and atomic live-flow publication fsync both file content and
the containing directory before the next state transition. This preserves the
backup-first and recovery contract across host or process crashes.

After an apply exception, recovery classifies the protected live file by its
exact source/candidate digest, not by whether the atomic-write call returned.
A directory-fsync error after rename can already have published the candidate;
that candidate must be restored and the source runtime restarted before the
lease is released. Unknown or unreadable live bytes, an incomplete restore,
or an offline runtime retain the lease and report incomplete rollback. A failure
before rename with exact source bytes and a healthy runtime requires no restart.

An exact-graph contract may pin a future activation boundary to a changed or
added function node. Preflight and apply then require the complete soak lease
and worst-case source rollback runtime before that boundary. Once the remaining
window is too short, source publication or restart is refused. Under a matching
`rollback-restart-required` v2 lease, `reconcile-current` is the forward-only
recovery: it validates the protected source, contract, and candidate backups,
publishes only the candidate when needed, restarts it, verifies the active
digest and PM2 identity, writes a durable `VERIFIED_PENDING_RELEASE` receipt,
releases the matching lease, and only then writes a success receipt. The same
stamp can resume from that verified receipt after interruption without another
restart, including when lease release already completed. Its earlier durable
intent remains marked `VERIFICATION_PENDING` if restart or verification fails.

This lease is the minimum production soak window. Do not delete or edit it to
force an unrelated rollout; wait for expiry or roll back the owning deployment.
Legacy candidate finalization remains a separate R4 live authorization even
though it does not change flow bytes or restart the process. Its receipt does
not contain the lease token.

Exact-graph contracts may authorize a `wires`-only change on an existing
`http in` node. The route ID and every other route field (including tab,
method, URL, name, and configuration) must remain structurally identical,
while the exact changed-field list and before/after node hashes pin the reviewed
rewire. Route additions and removals remain forbidden. Function-only contracts
continue to require the complete HTTP input set to be unchanged.

## Native editor: pausing the MAX inject schedulers

`reserve-editor-modified`, `confirm-editor-modified`, `finish-editor-modified`,
and `abort-editor-modified` use the same `flock` and lease path as reviewed-flow
deployment, but format-version 3 (`kind: editor-modified-nodes`) is deliberately
not an ordinary deployment.  While it exists, including after its nominal expiry,
ordinary preflight/apply/rollback/reconcile actions fail closed.  They must never
delete, reinterpret, roll back, write `flows.json`, or restart PM2 for this lease.

The only supported editor contract is `editor-pause-injects`: a full 4,857-node
graph whose only changes are `d: true` on inject IDs `e75785ffa19c2e20` and
`c1ecd06ce451751b`.  It pins both raw and deterministic canonical JSON SHA-256
digests; canonical JSON recursively sorts object keys and sorts nodes by `id`.
It cannot authorize wires, functions, configuration, additions, removals, or
tokens.  The exact operation evidence (raw source, canonical source/candidate,
and patch SHA) is input to the operation, not a browser credential or proof that
the editor accepted a deploy.

Reserve durably backs up source, contract, candidate, and an operator receipt
before publishing the v3 lease, and checks the online PM2 PID/restart identity.
It performs zero flow writes and zero PM2 restarts.  The authenticated operator
must use the normal Node-RED editor to modify the two existing nodes and choose
**Deploy modified nodes**.  Do not import a two-node array or POST one to
`/flows`; a native revision/HTTP 409 aborts the operation with no overwrite,
merge, or retry.

Confirm consumes a protected `0600`, single-link JSON `editor-ack.json` from the
same protected stage.  It binds deployment, contract SHA, hashed lease token,
source/candidate canonical hashes, the exact two IDs, `modified-nodes`, distinct
pre/post editor revisions, a successful non-conflict authenticated result, and
ordered request/ack times within the reservation deadline.  The artifact records
operator provenance; the helper does not claim to attest the browser session by
itself.  It writes its receipt (including the observed raw serialization and ACK
SHA) before starting a full 15-minute soak.  Re-entry verifies those durable
bindings and never replays editor actions.

Finish consumes the likewise protected stage `editor-observation.json`, bound to
the confirmation receipt SHA, post-revision, canonical candidate, unchanged PM2
identity, and an observation at least 15 minutes later.  It writes its receipt
before releasing only its lease and is idempotent after release.  Abort is
receipt-first and idempotent after a crash, but is allowed only while exact source
bytes/canonical graph and PM2 identity still prove no editor effect.  Any
source/candidate/identity uncertainty retains the lease for `OWNER_DECISION`;
this helper never re-enables the injects, rolls back, or restarts Node-RED.
Pausing schedulers does not establish a drain guarantee: previous HTTP/SDK
emission work remains `UNKNOWN`.

## Individual gates

```bash
npm run nodered:modular:pull-147 -- /absolute/new/external/workspace
npm run nodered:modular:verify -- --workspace /absolute/external/workspace
npm run nodered:modular:build -- \
  --workspace /absolute/external/workspace \
  --source-tab-label "LK Tournaments"
npm run nodered:modular:validate -- \
  --workspace /absolute/external/workspace \
  --source-tab-label "LK Tournaments"
```

## Deliberately not restored

The old wide `sync-games-source`, `prepare-147`, and `exports` commands remain
quarantined. Their patch chains and generated imports are not part of this
cohort and must not be run against a fresh live pull. A later recovery cohort
may add node-specific candidate construction after every patcher has relative
paths, exact preimage guards, focused tests, and a separate explicit deploy
approval.

## Guarded chat source check

The chat recovery cohort consumes the same freshly verified external workspace
and checks only 11 existing function nodes. It does not reconstruct chat routes
or produce an import:

```bash
node scripts/patch_nodered_chat_flow.mjs \
  --workspace /absolute/external/live-workspace \
  --output /absolute/external/new-chat-candidate/candidate.json \
  --report /absolute/external/new-chat-candidate/report.json
```

See `docs/NODERED_CHAT_RECOVERY_2026-07-26.md` for the fixed preimage and hold
boundaries.

## Guarded games-list identity check

```bash
node scripts/patch_live_games_list_identity.mjs \
  --workspace /absolute/external/live-workspace \
  --output /absolute/external/new-games-list-candidate/candidate.json \
  --report /absolute/external/new-games-list-candidate/report.json
```

This synchronizes only the active query and normalizer. It does not run the
legacy games constructor or touch similarly named orphan functions. See
`docs/NODERED_GAMES_LIST_IDENTITY_RECOVERY_2026-07-26.md`.

## Guarded direct game lookup check

```bash
node scripts/patch_live_games_direct_lookup.mjs \
  --workspace /absolute/external/live-workspace \
  --output /absolute/external/new-direct-lookup/candidate.json \
  --report /absolute/external/new-direct-lookup/report.json
```

This synchronizes only the active direct-lookup query. It does not add routes
or alter the Mongo, response, HTTP response, or diagnostic nodes. See
`docs/NODERED_GAMES_DIRECT_LOOKUP_RECOVERY_2026-07-26.md`.

## Guarded games create/upsert check

```bash
node scripts/patch_live_games_create_upsert.mjs \
  --workspace /absolute/external/live-workspace \
  --output /absolute/external/new-create-upsert/candidate.json \
  --report /absolute/external/new-create-upsert/report.json
```

This synchronizes only `Prepare game upsert` after verifying the exact six POST
routes and their full 21-node reachable graph. It does not import or deploy the
candidate. See `docs/NODERED_GAMES_CREATE_UPSERT_RECOVERY_2026-07-26.md`.

## Guarded tournament prepare check

```bash
node scripts/patch_live_tournament_prepare.mjs \
  --workspace /absolute/external/live-workspace \
  --output /absolute/external/new-tournament-prepare/candidate.json \
  --report /absolute/external/new-tournament-prepare/report.json
```

This verifies exact live, proves the committed tournament-ID/debug
intermediate, and builds the combined persistence-acknowledgement candidate.
It does not import or deploy the candidate. See
`docs/NODERED_TOURNAMENT_PREPARE_RECOVERY_2026-07-26.md` and
`docs/NODERED_TOURNAMENT_PERSISTENCE_ACK_HARDENING_2026-07-26.md`.

## Guarded Viva User-Agent candidate

The cross-tab Viva transport header is built from the same fresh verified live
workspace without editing function bodies or topology:

```bash
npm run nodered:viva-user-agent:patch -- \
  --workspace /absolute/external/live-workspace \
  --output /absolute/external/new-viva-user-agent/candidate.json \
  --report /absolute/external/new-viva-user-agent/report.json
```

The patcher adds only the fixed `User-Agent: PadlHub-LK/1.0` configured header
to bounded, URL-evidenced Viva HTTP Request nodes. It produces a candidate only;
see `docs/VIVA_USER_AGENT.md` for scope, review and post-deploy evidence gates.

## Guarded split pricing contract candidate

The split pricing cohort replaces only the function bodies of the existing
`Prepare split game payment`, `Prepare split join payment`, and
`Route Viva split payment` nodes after verifying the exact live flow and all
three function preimages:

```bash
npm run nodered:split-create-contract:patch -- \
  --workspace /absolute/external/live-workspace \
  --output /absolute/external/new-split-create-candidate/candidate.json \
  --report /absolute/external/new-split-create-candidate/report.json
```

The builder preserves node IDs, wires, links, and HTTP routes and never imports
or deploys its output. It fails closed after any live drift. The separately
approved provider-mutation and cleanup procedure is documented in
`docs/MANAGED_SUBSCRIPTION_SYNTHETIC_CREATE_CANCEL_HAR.md`.

## Guarded split pricing recovery candidate

Games created before durable draft persistence can retain a zero-amount paid
organizer booking while losing `selectedPaymentMode` and the pricing-policy
snapshot. A narrowly identified direct recovery can also retain a paid one-time
organizer at the campaign amount while losing the pricing-policy snapshot. The
focused recovery candidate replaces only `Prepare split join payment` and
`Route Viva split payment` after verifying their exact live preimages:

```bash
npm run nodered:split-pricing-recovery:patch -- \
  --workspace /absolute/external/live-workspace \
  --output /absolute/external/new-split-pricing-recovery/candidate.json \
  --import /absolute/external/new-split-pricing-recovery/nodes.import.json \
  --report /absolute/external/new-split-pricing-recovery/report.json
```

Recovery is fail-closed: the exact stored organizer booking must be an active,
non-cancelled Viva `SUBSCRIPTION` booking for the same exercise before the
server requests the campaign for the stored date, station, and room. A one-time
recovery is allowed only for the exact
`missing_lk_record_after_successful_split_create` +
`direct_guarded_mongo_upsert` marker, matching paid amounts in the recovered
game, one exact active `ON_PLACE` organizer booking, and one exact `PAID` Viva
transaction for the stored organizer, booking, date, and amount. Before any
one-time payment URL is returned, the explicit provider `toPay` must equal the
canonical server-side split amount; a missing amount is read back by transaction
ID and a mismatch fails with `SPLIT_PROVIDER_AMOUNT_MISMATCH`. The builder does
not import, deploy, restart Node-RED, or mutate game/provider data.

## Referral attribution and protected Viva credential candidate

The former referral attribution and bounded subscription credential remediation
used a two-phase, function-only workflow. After the Piter sales graph became atomic,
both legacy commands remain present only as fail-closed guards:

```bash
npm run nodered:referral-attribution:audit -- \
  --workspace /absolute/external/live-workspace
```

The audit verifies source provenance first, then stops with
`UNBOUND_AFTER_PITER_ATOMIC_SALES` without writing review artifacts. The candidate
command is likewise blocked and writes no output:

```bash
npm run nodered:referral-attribution:candidate -- \
  --workspace /absolute/external/live-workspace \
  --contract /absolute/external/live-workspace/referral-attribution-review/referral-attribution.preimage-audit.json \
  --expected-contract-sha256 <reviewed-contract-sha256> \
  --output-dir /absolute/external/live-workspace/referral-attribution-candidate
```

Do not bind a reviewed SHA or reuse a historical function-only artifact. A future
release must first rebuild and independently review an exact-graph contract that includes
the atomic Piter topology. Provisioning protected runtime configuration, reviewed-flow
deploy, provider rotation and revocation remain separate R4 gates.

## Bounded release authorization and evidence reuse

One approval of a concrete critical release can cover its specified preimage check,
source-driven candidate, reviewed apply, postcheck/observation and guarded recovery.
Do not request a new confirmation at each unchanged step. Source, scope, target or
material-condition drift requires a new decision. Packet/contract/plan tooling remains
responsible for source/candidate identities, results and concrete blockers; reuse unchanged
outputs instead of manually copying evidence. A fresh live preimage remains mandatory at
real apply. Wide commands remain quarantined and unified subscription enforcement remains
one graph. Frontend CI/release requires no live snapshot or subscription runtime readiness.
The first subscription release may cover one product and one working end-to-end scenario.

### Проверка выхода по абонементу

Для `POST /lk/games/:gameId/split/leave` и удаления администратором с возвратом посещения при подготовке выпуска применяйте `composeSplitLeaveVisitGuard` из `scripts/lib/splitLeaveVisitRelease.mjs` к приватному проверенному снимку 147. Функция проверяет исходный SHA и возвращает граф и контракт. Экспортировать боевой JSON в Git не нужно.

- `lk_split_leave_operation_start_build_20260801` через выход 3 сначала читает операцию по ключу.
- `lk_split_leave_operation_route_20260801` сохраняет обработку существующей операции. Выход 6 направляет новую на проверку Viva.
- `9878400d518ebcbd` проверяет брони и способ возврата только через GET. Для SERVICE нужен положительный объём списания из ЛК или точной активной брони, сверенный с экземпляром абонемента. Для нескольких мест объём требуется отдельно по каждому. Выход 7 возвращает проверенный запрос к созданию операции.

При неизвестном количестве ответ 409 NEEDS_VISIT_COUNT предшествует STARTED, блокировке состава и отмене. Участник остаётся в игре. Действующие и ранее отправленные операции сохраняют штатное восстановление. Не снимайте их блокировки без сверки с провайдером.

Проверка с закрытым снимком выполняется командой `LK_SPLIT_LEAVE_VISIT_FLOW=/absolute/path/to/source.flow.json node --test scripts/tests/splitLeaveVisitGuard.test.mjs`. При выпуске и восстановлении согласуйте SHA графа, селектор запуска и проверку связанного worker.
