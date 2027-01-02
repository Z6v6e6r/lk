# Community Rating Recalculation

## Purpose

The community rating read path first looks for prepared documents in `community_rating_snapshots`.
This worker fills the rating storage collections from authoritative community source data:

- `lk_communities`
- `lk_community_feed`
- `lk_games`
- `tournaments`
- `lk_training_visits`
- `rating_events`
- `player_rating_state`

The client must not calculate ratings. It should read the prepared snapshot through the community rating API.

## Jump exhibition community

For `community_1793001495612_падлхаб-команда` only, the owner selected Jump as the primary community ranking. Its ranking screen reads `GET https://padlhub.su/jump-live-api/community-ranking?communityId=…` with the existing profile bearer token and `credentials: omit`. It does not request sporting snapshots or change their formulas, collections or recalculation workers. Every other community keeps the existing provider and filters.

The Jump service verifies current community membership (existing identity cache, at most 30 seconds) and negotiates `jump-community-ranking-v2` with the safelisted `Accept: application/vnd.padlhub.jump-community-ranking.v2+json` header: `communityId`, `rule`, `lives`, `retentionHours`, `total`, up to 100 ranked `rows` and nullable `me`. Each row contains only run `id`, `rank`, display `name`, `stars`, `elapsedMs` and server-derived `isCurrentUser`; private profile identifiers are never returned. `me` retains the actual position beyond the first 100 rows. One best attempt per verified profile is selected by stars descending, then elapsed time ascending. Results and the best attempt of each profile are permanent. V2 returns `retentionHours: null`; the UI says «за всё время». The 500-attempt/profile cap is removed for permanent storage and v2. Every durable UUID receipt remains on disk; the in-memory ranking index keeps one best row per profile.

Missing authentication is 401, nonmembership is 403, wrong community/query is 404, verification/storage unavailability is 503. Errors must not render a sporting zero or an empty successful result. Default v1 remains a truthful 48-hour read-only compatibility view for old open pages; it never deletes the archive. It may return an explicit upgrade error beyond its legacy 500-profile bound. A v2 client accepts the existing v1 response during rollout, so publish the new frontend first and then the permanent backend. Only this GET/OPTIONS route accepts exact cabinet origin `https://padlhub.ru` in addition to the configured game origin; it allows the Authorization header, without credentials or wildcard CORS. Existing game-write, enrollment and stream policies remain unchanged.

The frontend clears previous profile data on remount, aborts on unmount, refreshes visible screens every 30 seconds, coalesces in-flight reads and backs off errors to 60 seconds. A temporary failure can retain explicitly labelled last-known rows; 401/403 clears them. Deployment order: publish the backward-compatible main client through the approved complete-bundle process, then publish the permanent backend and verify the negotiated v2 response and retained receipts. The isolated game publisher cannot update the cabinet bundle. Frontend rollback returns to the preceding complete bundle and its truthful v1 view. Backend recovery must never restart the old 48-hour pruner after permanent storage activates: use a verified permanent-policy predecessor, or safely stop the companion while preserving all files. Health/manifests pin `resultStoragePolicy: permanent-v1`; no real archive migration/deletion is needed. Already-deleted pre-upgrade data cannot be recovered by this change.

Every current `lk_communities.members` entry is materialized in every requested snapshot period, including members with no game, tournament, or visit facts. Such a base row keeps the canonical `currentLevel` from `player_rating_state`, has zero scores/counters and the `no_activity` badge. It does not create a synthetic row in `community_rating_facts`.

## Player Rating API

`GET /lk/communities/:communityId/players/:playerId/rating` returns one minimal rating row for a station device or another ID-aware client. The public-path alias is `GET /communities/:communityId/players/:playerId/rating`.

- `playerId` must exactly match one of the member ID fields (`id`, `clientId`, `userId`, `uuid`, `playerId`); phone and name are never identity fallbacks for this endpoint.
- query parameters `tab=overall|dynamics|games|tournaments` and `period=all|30d` select the prepared snapshot;
- the response contains rating metrics and snapshot metadata only, without player name, phone or avatar;
- missing community/member returns `404`;
- missing snapshot returns `503 RATING_SNAPSHOT_NOT_READY`;
- an existing member missing from a stale snapshot returns `503 PLAYER_RATING_NOT_READY` until recalculation completes.

The Node-RED source functions live in `scripts/nodered_community_player_rating_nodes/`. The focused patcher `scripts/patch_nodered_community_player_rating_flow.mjs` accepts the default modular source only when its metadata proves a fresh exact live-147 pull; it produces a focused import and does not deploy it.

## Overall Formula

The overall score uses normalized component values on the 0–100 scale:

```text
overall = games × 0.20 + tournaments × 0.60 + activity × 0.20
```

Formula changes require a new calculation version and a full recalculation before the API starts requesting that version.

## Storage

The recalculation worker writes in this order:

1. `community_rating_facts`
2. `community_rating_player_aggregates`
3. `community_rating_snapshots`

The worker creates rating indexes before writes unless `--skip-indexes` is passed.

## Game Fact Rules

- Game facts are built only for final `CONFIRMED` match results. `PENDING_REVIEW`, `DISPUTED`, `CORRECTION_PENDING`, and `NO_RESULT_EXPIRED` are excluded from final community rating snapshots.
- Pairings are resolved per set from `metadata.matchResult.setPairings[setIndex]`. If a set has no explicit pairing, the worker reuses the last known pairing; if none exists yet, it falls back to `metadata.teamSlots`.
- Player resolution includes `participants`, `playerPool`, and `waitlist` sources, so a player who appeared in a set can be rated even when they are not in the final four `teamSlots`.
- A game published in multiple communities contributes facts only for players who are members of the recalculated community.
- Each recalculation batch deletes stale facts for the community/calculation version before inserting current facts. This prevents old confirmed facts from surviving after a game becomes no-result/expired or otherwise non-final.

## Visit Fact Rules

- Training visits affect only `activityScore`, `totalEventsPlayed`, `lastActivityAt`, and `visitsAttended`; they do not affect game score, tournament score, or player level.
- Visit facts are built from materialized `lk_training_visits` rows matched to community members by `id` or normalized phone.
- A row is counted only when the visit is confirmed (`visitConfirmed`, `visited`, `attended`, `checkedIn`, or an attended/completed/visited status) and the visit time is not in the future relative to `collectedAt`.
- Cancelled, waitlist, pending, unpaid, failed, no-show, and explicitly `visitConfirmed=false` rows are excluded.
- The recommended materialized source is Viva exercise booking rows for group trainings with `visitConfirmed === true`.
- The materialized id must be deterministic per attendance, for example `viva:<exerciseId>:client:<clientId>` or `viva:<exerciseId>:phone:<phoneNorm>`. The sync must update the current state and archive stale rows for the scanned exercise when a booking is no longer confirmed.
- If Viva returns multiple confirmed booking rows for the same client/phone in one exercise, they are deduplicated to one attendance fact.
- Rows with explicit `communityId`/`relatedCommunityId` stay in that scope. Otherwise a visit is counted only for the mapped PadlHub station community and only when the attendee is its member. It is never broadcast to every community membership.

## Unified level ledger

- `currentLevel` is hydrated from `player_rating_state`, not from a stale member snapshot.
- game and tournament `ratingDelta` are summed from immutable `rating_events`.
- historical tournament events before the state cutover participate in dynamics but carry `applyToState=false`.
- snapshots expose `dataThrough`, `sourceVersion` and `calculationVersion`.
- when a versioned snapshot is missing, API returns degraded `503 RATING_SNAPSHOT_NOT_READY`; the old game/tournament-only fallback is not used because it omits visits and canonical level events.

## CUP-only player levels

Game results, ordinary tournaments, FPR awards and roster initialization update
the CUP ledger, canonical state and its compatibility view. They do not enqueue
new Viva level writes. Preserve pre-cutover queues and historical event types
for audit and deterministic replay. No provider dispatch or queue replay is
part of this change.

## Missing canonical levels at FPR roster preparation

The FPR start helper preserves an existing canonical state, a complete valid ledger
history, or an exact numeric compatibility value. Only if all three are absent does the helper verify the exact
client identity in Viva. It ignores custom fields, including numeric and letter
levels. The approved FPR-only baseline of 1 is recorded as CUP_UNRATED_DEFAULT_1.
Provider failures, ambiguous identities and contradictory local levels abort
the entire roster. Ordinary profiles stay unrated until CUP assigns a level.
Provider reads happen before the retriable transaction; evidence expires after
15 seconds and is checked again before writes. Browser input cannot supply levels
or provider evidence. Existing canonical players do not require a Viva lookup.

`scripts/build_fpr_start_bootstrap.mjs` packages the clean-source helper and binds
it to the installed worker's eleven formula/replay/locking module hashes. A helper-only
release does not change Node-RED nodes or require a Node-RED restart. Verify its
manifest, live dry-run, exact worker hashes and previous symlink before an
authorized switch; keep the previous release for guarded rollback.

FPR roster preparation first reads all existing canonical players in one read-only
snapshot transaction, preserving identity/alias checks, precision and event versions.
This path takes no worker lock and calls no provider. A missing canonical player
switches to initialization: acquire the original data lock and re-read the whole
roster before planning or writing. Initialization remains an atomic transaction;
competing initializers cannot create duplicate baselines or partial rosters.

Scheduled jobs now hold `/var/lock/padlhub-rating-schedule.lock` for their whole run.
The existing `/var/lock/padlhub-rating-worker.lock` protects only personal-rating
planning, mutation and individual outbox sends. Viva attendance sync, community
policy/network work and community table recalculation hold only the schedule lock.
Each queued outbox row is re-read under the data lock before sending, so a roster
initialization can supersede a pending row between sends. New players may still
briefly wait for an actual personal-rating write/send; they no longer wait for
community table recalculation. Existing canonical rosters never wait for either.

The incremental worker also checks settled FPR results before acquiring the
personal-rating lock. It reuses that read-only result only if the preview found
no writes, the FPR sources still match, the legacy tournament pass made no
player projections, and no canonical player state was updated during the
preview. A changed input, a timed-out preview, or any planned write uses the
regular locked pass. Full safety runs always use the locked pass. The incremental
job scans the FPR player histories again on its next run.

Release this change as a coordinated worker + helper update from clean, pushed
source. Keep scheduled jobs quiescent during the guarded worker `current` switch;
verify the original data lock and schedule lock are both free before switching.
Install and verify the worker (including `scripts/lib/ratingDataLock.mjs`) before
building/verifying/switching the helper against its eleven runtime hashes. Do not run
old and new schedule wrappers concurrently during rollout. Existing Node-RED
endpoints, initializer nodes and the 25-second child deadline remain unchanged.
Rollback uses the retained worker/helper pair under the same quiescence checks;
there are no schema changes or corrective data operations in this release.

For an erroneous default-1 bootstrap in a still-open, unawarded FPR protocol,
`scripts/build_fpr_bootstrap_recovery.mjs` builds the private root-only recovery
runner. Its `prepare -> rehearse -> apply -> postcheck` sequence uses the common
worker lock, server-private durable preimages, an aborted transaction rehearsal,
exact-source guards and one atomic correction. The request names one client,
protocol and preincident community level. It preserves the original bootstrap,
adds an evidenced effective-time correction, repairs the frozen start and its
canonical version, and advances revision together with an admin audit entry.
Scores, pairings, seed, rest lot, standings and sports timestamps stay unchanged.
A real metadata fence protects the source community evidence; member data and
the community's activity timestamp are preserved. Finalized protocols, additional
history or awards, active projections and changed preimages require a new review.
After an ambiguous commit, use the existing packet's postcheck/readback rather
than repeating apply. Legitimate scoring after commit may invalidate the strict
source postcheck and requires reading the later state, not rolling back blindly.

## Training Visit Sync

`lk_training_visits` is filled by `scripts/sync_training_visits_from_viva.mjs`.
Default mode is dry-run. `--apply` writes only to `lk_training_visits`.

Dry-run a date range:

```bash
npm run visits:sync-viva -- --date-from 2026-06-01 --date-to 2026-07-07 --mongo-uri "$MONGODB_URI" --out tmp/training-visits-sync-dryrun.json
```

Apply after reviewing the report:

```bash
npm run visits:sync-viva -- --date-from 2026-06-01 --date-to 2026-07-07 --mongo-uri "$MONGODB_URI" --apply --out tmp/training-visits-sync-apply.json
```

Important sync behavior:

- group trainings are filtered by Viva type ids `605,847,963,1208` and the PadlHub group-schedule station whitelist;
- historical exercise ids are loaded from the Viva public end-user exercise list with `includePast=true&past=true`, while attendance confirmations are still loaded from Viva Admin bookings for each exercise id;
- confirmed rows are upserted with ids like `viva:<exerciseId>:client:<clientId>` or `viva:<exerciseId>:phone:<phoneNorm>`;
- by default, previously materialized active rows for scanned exercises are archived when the current Viva bookings no longer confirm attendance;
- use `--keep-missing` only for investigation, not for the normal rating pipeline;
- use `--all-studios` or `--studio-ids <csv>` only when the business scope changes.

## Commands

### Frozen tournament membership plan

For a reviewed historical tournament-membership plan, use the guarded executor.
The full plan must be a private (`0600`) absolute-path file, contain no quarantine
rows, match its canonical SHA-256, and be no older than 15 minutes. Dry-run is the
default and verifies the current community membership preimage without Mongo writes:

```bash
npm run community:memberships:apply-plan -- \
  --plan /absolute/private/plan-full.json \
  --flow-file /root/.node-red/flows.json
```

Apply requires a separately approved live-data gate, the exact fresh plan SHA, a
narrow backup directory, and a private report path. Backup v2 records both the
plan-bound membership fingerprint and the full BSON community preimage. Every Mongo
transaction attempt rechecks that full preimage before any membership or audit write,
and the committed full postimage is pinned in the execution ledger:

```bash
npm run community:memberships:apply-plan -- \
  --plan /absolute/private/plan-full.json \
  --flow-file /root/.node-red/flows.json \
  --apply \
  --confirm-plan-sha <fresh-plan-sha256> \
  --backup-dir /absolute/private/backups/<operation> \
  --report /absolute/private/reports/<operation>-apply.json
```

Recovery is a separate live-data operation. It requires both the plan SHA and the
backup file SHA. Restore replaces the exact target community preimages only while
the current full BSON documents still match the postimage pinned by apply; this is
checked before and inside the restore transaction. Any intervening community change
fails closed instead of being overwritten:

```bash
npm run community:memberships:apply-plan -- \
  --plan /absolute/private/plan-full.json \
  --flow-file /root/.node-red/flows.json \
  --restore \
  --confirm-plan-sha <plan-sha256> \
  --backup /absolute/private/backups/<operation>/membership-<sha>.ejson \
  --confirm-backup-sha <backup-sha256> \
  --report /absolute/private/reports/<operation>-restore.json
```

Membership apply and rating recalculation are separate gates. After a successful
membership postcheck, run a scoped rating dry-run for each affected community and
review it before authorizing rating writes.

Dry-run one community:

```bash
npm run rating:recalculate -- --community-id <community-id> --mongo-uri "$MONGODB_URI" --dry-run
```

Recalculate one community:

```bash
npm run rating:recalculate -- --community-id <community-id> --mongo-uri "$MONGODB_URI"
```

Recalculate all active communities:

```bash
npm run rating:recalculate -- --all --mongo-uri "$MONGODB_URI"
```

Local wrapper for all communities:

```bash
npm run rating:recalculate:all -- --mongo-uri "$MONGODB_URI"
```

Dry-run for all communities:

```bash
npm run rating:recalculate:all -- --mongo-uri "$MONGODB_URI" --dry-run
```

Limit periods or tabs:

```bash
npm run rating:recalculate -- --community-id <community-id> --mongo-uri "$MONGODB_URI" --periods month,30d,all --tabs overall,games
```

Rating periods:

- `all` — рейтинг за все время;
- `month` — текущий календарный месяц по Москве (UTC+3), с первого числа до времени расчёта; UI показывает название месяца, например «Октябрь»;
- `30d` — последние 30 суток, сохранённый API-период для совместимости.

Legacy request aliases such as `7d`, `week`, `90d`, and `quarter` are normalized to `30d` for compatibility.

## Scheduling

Recommended production schedule:

- before each community recalculation, the worker plans exact Time for Friends
  participant enrollment from active tournament publications; ambiguous targets
  are quarantined and never selected by station/community name;

- run after confirmed game result publication;
- run after tournament standings finalization;
- run after training visit confirmation sync;
- run every 15 minutes as a safety net;
- run full `--all` recalculation after formula/version changes.

Versioned cron on `lk-primary-147` after a successful dry-run:

```cron
*/15 * * * * /opt/padlhub-rating-worker/current/deploy/rating-worker/run-incremental.sh
17 3 * * * /opt/padlhub-rating-worker/current/deploy/rating-worker/run-full.sh
```

After formula/version changes, run dry-run first and preserve the report:

```bash
npm run rating:recalculate:all -- --mongo-uri "$MONGODB_URI" --dry-run > tmp/community-rating-recalc-all-dryrun.json
```

## Postcheck behavior for versioned snapshots

`scripts/postcheck_community_rating_147.mjs` now classifies versioned
`community_rating_snapshots` by active community list (`archived !== true`) and
uses active snapshots for matrix/unique/formula/`lastRatingChangedAt` checks.
Snapshots for unknown communities are tracked as `orphan` aggregates and are not
blocking; snapshots without a normalizable `communityId` remain fail-closed.

When visit activity is involved, run the visit sync dry-run/apply before the rating recalculation dry-run/apply.

## Versioning

Every new fact, aggregate, and snapshot is tagged with `community-rating-v1.3.0`.
When the formula changes, increment the calculation version and run a full recalculation.


## Calendar-month top 20 and published events

The additive routes below are generated by
`scripts/patch_nodered_community_monthly_flow.mjs`. They read only public (`OPEN`)
communities, recheck visibility on every request, and reject unknown/closed
communities and duplicate community IDs. Query-string identity is never an
access grant. The legacy `period=30d` route keeps its rolling-period contract.

### `GET /lk/communities/:communityId/rating/monthly`

Returns a prepared JSON report for the current calendar month in
`Europe/Moscow`: inclusive Moscow midnight on day 1 to exclusive midnight on
day 1 of the next month. An event belongs to its published scheduled month,
including a tournament administratively completed later. Game dates come from the
linked game booking (date/time or explicit ISO fields), rather than the publication
creation time; future events are
excluded. Confirmed training visits must also fall in this calendar window.

The existing `community-rating-v1.3.0` formula and ranking are reused:
`games × 0.20 + tournaments × 0.60 + activity × 0.20`. Normalization covers the
entire community before the first 20 rows are selected. Members with no points
remain eligible for rows. `totalMembers`, `activeMembers` and `tournamentsCount`
refer to the complete monthly population.

Response fields: `communityId`, `communityName`, `communityLogoUrl`, `month` (`YYYY-MM`),
`period=calendar_month`, `timeZone`, `from`, `until`, `updatedAt`, `dataThrough`,
`stale`, `calculationVersion`, `columns`, `totalMembers`, `activeMembers`,
`tournamentsCount`, `limit=20`, `items`.

Each item matches the report columns: `rank`, `initials`, `playerName`, `avatarUrl`,
`overallScore`, `scoreDisplay` (decimal comma), `currentLevel`, `levelDirection`
(`up|down|flat`), `lastRatingDelta`, `tournamentsPlayed`,
`tournamentMatchesWon`, `tournamentPointsScored`, `tournamentPointsDiff`.
The arrow uses the existing last personal rating delta, rather than position
movement. Phone numbers and internal player identities are excluded, including
phone-only name fallbacks. Numeric scores are rounded to at most two decimals.

The HTTP response sorts by numeric `rank` before selecting up to 20 rows. A
community with at least 10 members therefore supplies at least 10 rows, including
members with zero points. Smaller/empty communities return their actual members;
clients must not invent players to pad the table. Old prepared v1 reports remain
readable with `avatarUrl=null`; avatars become available after the next authorized
monthly worker run with this source. No rating formula or write schedule changes.

Header fields come from the current community document on each request, so changing
the name/logo does not wait for the monthly worker. Both new endpoints include
`communityName` and nullable `communityLogoUrl`; use the same logo for the screen
header and event card scale. Relative `/lk/...` media paths resolve against
`https://padlhub.su`, as in the existing community media API. Legacy embedded logos
use `/lk/media/community-logo-legacy/:communityId` instead of returning base64 data.

Reports are atomically replaced in `community_monthly_reports` using the
unique `_id` derived from community ID and month. They do not enter the legacy
snapshot matrix or alter its health checks. A missing/incompatible current-month
report returns `503 MONTHLY_RATING_NOT_READY`; a report older than 16 hours
returns `stale=true`. Month rollover requires the first scheduled run or an
approved initial run before the new report is available.

### `GET /lk/communities/:communityId/events`

Lists published tournaments, games and training/events. Default `scope=upcoming`
includes future and currently running events; `scope=all` also includes history.
Archived, cancelled, draft, hidden and private publications/sources are excluded.
The endpoint reads stored publication/source availability; it does not fetch live
Viva capacity or reserve a place. Each item includes `postId`, `eventId`, `kind`,
`title`, `startsAt`, `endsAt`, `timeZone`, `status`, `signupUrl`, `canRegister`,
`availabilitySource=published_community_data`.

The response also includes `communityName` and `communityLogoUrl` at the top level.
Card additions are backward compatible; the original uppercase `kind` stays intact:

| Field | Screen use / contract |
| --- | --- |
| `cardKind` | `game`, `tournament`, or `friends`; `friends` requires the explicit marker or the existing “Время для друзей” direction ID `5278`. Other training/generic events have `null`; screens showing only these three card types can filter them out. |
| `title` | Current source title (`metadata.gameTitle` for games), then published title; a friends event without a title uses its Moscow time range. |
| `startsAt`, `endsAt`, `timeZone` | ISO instants and `Europe/Moscow`; current stored source schedule takes precedence over a saved publication snapshot. Existing one-hour / three-hour fallback durations remain when no end is stored. |
| `date`, `endsDate`, `dateLabel` | Moscow `YYYY-MM-DD` start/end dates and Russian start badge, e.g. `6 октября`. Different dates identify an overnight event. |
| `timeFrom`, `timeTo`, `timeDisplay` | Moscow `HH:mm` and ready label, e.g. `20:00–22:00`, independent of the consumer/server timezone. |
| `photo` | Safe public image URL from source or publication; `null` when absent. The screen may select from its prepared placeholder images when null or on image load failure. The API does not invent a photo or request an external image service. |
| `stationId`, `stationName`, `address` | Stored station/studio identity, name and street address. Missing values are `null`; a court/room name is never substituted for a street address. Many old game bookings contain no address. |
| `levelFrom`, `levelTo` | Numeric level or label (`D+`, `C+`, etc.), nullable. Games use `settings.minRating/maxRating`; tournaments use explicit bounds or sorted `accessLevels`. Zero is a valid lower bound. |
| `spotsTaken`, `spotsTotal` | Nullable nonnegative integers from current stored source, with publication fallback. Game occupancy counts the deduplicated confirmed roster, excluding waitlist/pending/cancelled players. Capacity uses `invite.maxPlayers`, then singles=2 / doubles=4. A present empty roster means zero. Tournament counts use the stored counters; unknown counts remain null. |
| `players` | Up to four confirmed game/friends players in roster order, each **only** `{playerName, avatarUrl}`. Friends sources stored as tournaments use the same preview. Occupancy counts the whole roster, even when more than four players exist. Other event types return `[]`. Missing avatars are null, identity/phone-only names become `Игрок`; IDs, phones, booking/payment fields and waitlist are never returned. |

Media URLs accept HTTP(S) only, reject embedded credentials, executable schemes
and credential query parameters. Names and titles are text: consumers must render
them using `textContent`/escaped text, not HTML. Game `settings.isPrivate` is checked
before exposing any event/card/roster. Data remains a stored snapshot of availability;
`canRegister` is the existing publication registration hint, not a live capacity guarantee.

For example, the additional fields on an upcoming game item can be:

```json
{
  "kind": "GAME",
  "cardKind": "game",
  "title": "Вечерняя игра",
  "startsAt": "2026-10-20T17:00:00.000Z",
  "endsAt": "2026-10-20T19:00:00.000Z",
  "timeZone": "Europe/Moscow",
  "date": "2026-10-20",
  "endsDate": "2026-10-20",
  "dateLabel": "20 октября",
  "timeFrom": "20:00",
  "timeTo": "22:00",
  "timeDisplay": "20:00–22:00",
  "photo": null,
  "stationId": "example-station",
  "stationName": "Станция",
  "address": null,
  "levelFrom": "D+",
  "levelTo": "C+",
  "spotsTaken": 1,
  "spotsTotal": 4,
  "players": [{ "playerName": "Участник", "avatarUrl": null }]
}
```

For both screen ranking tables bind `items[].rank`, `playerName`, `avatarUrl`,
`tournamentsPlayed` (“Турниры”), `tournamentMatchesWon` (“Победы”), `scoreDisplay`
(“Очки”, or format numeric `overallScore`), `levelDirection` and `lastRatingDelta`.
The logo for each card comes from the top-level `communityLogoUrl`, avoiding
duplicate values and extra `GET /communities/:id` requests.

Registration links use the published stable event ID and the existing routes:
`https://padlhub.ru/tournaments?tournamentId=...`,
`https://padlhub.ru/game_join?gameId=...`,
`https://padlhub.ru/group_schedule?exerciseId=...`. Generic events may use only
these known public routes with one allowed ID parameter. Raw credentials and
arbitrary registration URL parameters are never forwarded. Completed/past events
have `signupUrl=null`; current events may have a link but `canRegister=false`.

Pages scan up to 200 publications sorted by publication `id`. Follow
`nextCursor` while `hasMore=true`, even when a page has no available items.
Items are sorted by start time within each page and deduplicated by kind/event ID
within that page; consumers merging pages should use the same key. Conflicting
source aliases are excluded rather than guessing a registration target.

Touched Node-RED source functions: `prepare`, `community`, `monthly_response`,
`events_response`; `events_query` / `tournaments_query` consume the extended
`publicEventSourceProjection` allowlist from `monthlyContract.ts`. The focused
builder `patch_nodered_community_monthly_flow.mjs` bundles these sources and checks
compilation, IDs, wires and idempotency in the regression fixtures. No tracked
flow JSON/import is regenerated here. A real release still requires a fresh live
preimage and separately authorized import/worker activation; the older modular
validator checks unchanged-tab extraction and cannot validate additive routes.

### Recalculation and completion

`scripts/community_monthly_worker.mjs` prepares all active communities twice a
day, at **05:00 and 14:00 Europe/Moscow**. The runtime flag is default-off;
activation and flow/worker deployment are separate approved operations. See
`deploy/rating-worker/README.md` for the timer, shared lock and rollout order.

Before each report, the worker considers unfinished published tournaments. It
waits until `max(actualStartedAt/createdAt, publishedStart) + 3 hours`, requires
all scheduled rounds and valid entered integer scores, and preserves the stored
rounds/results. Missing or conflicting start times/IDs, incomplete scores,
existing tournament ledger events, start-rating overrides and newer canonical
player levels are reported for review. Partial results are not invented or
silently converted to losses.

Unattended apply requires guarded live result/create writers. Closure takes an
EJSON preimage, fsyncs it and its directory, then uses a conditional write over
the read lifecycle/results. A concurrent change skips that source; readback must
confirm completion, standings and unchanged rounds. Closed initial-create retries
are atomic no-ops with HTTP 409, and stale result saves also fail with HTTP 409.
The worker uses the existing recalculation function, has no TV-stop commands,
and does not directly modify canonical player ledger/state or provider data.

Checks: `npm run test:community-rating`, `npm run test:rating-worker-release`.
The `Community monthly MongoDB integration` CI job runs closure/create conflicts
against an isolated MongoDB 8 service matching the production major; without
`COMMUNITY_MONTHLY_TEST_MONGO_URI`, that integration test is explicitly skipped.

## Current calendar month rollout

The formula and calculation version remain unchanged. The new `month` snapshot
uses the same facts and score calculation as the monthly awards report. Games and
visits use their existing occurrence timestamp. Finalized tournaments use the
scheduled start from their community post (then tournament start fields, then the
existing completion timestamp when no scheduled date is available). Closing a
September tournament in October does not add its points to the October ranking.
The original completion timestamp still governs `all` and `30d`.

The incremental worker refreshes all active communities when its successful-job
month marker is absent or differs from the current Moscow month. The marker is
advanced only after a successful run. Every batch uses one calculation timestamp.
API queries reject a previous month's `month` snapshot. The client rejects a
period mismatch and an old monthly snapshot rather than displaying rolling scores,
and changes its cache key and label on month rollover or window focus.

Release order, after separate live authorization:

1. Build a worker release from the pushed task branch and rehearse its dry-run.
2. Recalculate prepared `month` snapshots for active communities; preserve postchecks.
3. Patch only the live community rating normalization/query functions using a
   fresh verified live flow and guarded preimages. Do not run the legacy wide
   `patch_nodered_communities_flow.mjs` constructor against production.
4. Release the frontend after verifying `/lk/communities/:communityId/rating?period=month`
   returns current-month snapshots for overall, games and tournaments.

Source changes are in `contract.ts`, `facts.ts`, `aggregates.ts`,
`rating_worker.mjs`, and the source templates `normalizeRatingPeriod`,
`getRatingPeriodStartTs`, `fnRankingQuery` in
`scripts/patch_nodered_communities_flow.mjs`. No import/export flow JSON is
generated by this change.

A frontend/Node-RED rollback can restore the old `30d` control without changing
scores. Keep the month-aware worker during that rollback: an older worker's
postcheck expects only eight snapshots per community and may flag the additional
monthly snapshots. Removing snapshots or rolling back the worker requires a
separately reviewed operational plan.

## Турнирные очки сообществ с января 2027

Месяц определяется началом турнира по Москве. В зачёт идут завершённые турниры,
опубликованные в сообществе, с подтверждённым участием по ID. Для официального
«Итога Лиги» направление Viva значения не имеет. Правила вступления не меняются.
Вклад турнира равен 150 + набранные очки − пропущенные очки + 300/200/100
за первое/второе/третье место. Ограничения на разницу нет. Берутся шесть лучших
полных вкладов и отдельно по 150 за четвёртое и восьмое участие. При равной
сумме выше игрок с большим числом первых мест за весь месяц, затем место общее
(1, 1, 3). История v1, игры, общий период, посев, уровень игрока и Viva остаются отдельно.

В парном американо и парном мексикано место определяется по постоянным
парам из `params.pairAssignments` по правилам таблицы турнира до отбора
участников сообщества. Каждый партнёр получает полный бонус за место пары
(+300, +200 или +100). Первое место засчитывается обоим. Лучшие шесть и
бонусы за число участий считаются отдельно для каждого игрока.
Если составы пар отсутствуют, пересекаются или противоречат протоколу,
`invalidRows` блокирует публикацию v2 до проверки данных.

### Подготовка и контроль включения

1. Сверить ID всех сообществ с турнирным зачётом, включая Лигу. Один JSON-массив
   `COMMUNITY_POINTS_IDS` используется в ЦУП, новом расчётчике и при генерации потока.
   Обновлять синхронно при изменении состава. Не сохранять рабочие ID и потоки в Git.
2. Собрать чистую версию через `node scripts/build_rating_worker_release.mjs --out <new-dir>`.
   Установить отдельно в /opt/padlhub-community-points/current с зависимостями выпуска.
   Не заменять текущий расчётчик, FPR или ежемесячные отчёты. Проверить права на
   /etc/padlhub-community-points.env, версию Node, общие блокировки и уникальный
   индекс community_rating_snapshots (communityId, period, tab, calculationVersion).
3. Запустить `deploy/rating-worker/run-community-points.sh` без --apply для проверки
   текущего месяца и с --next для следующего. Сверить время, размеры, invalidRows,
   nonMembers, количество турниров и участников по индексу в списке. Подтвердить
   отсутствие конкуренции с основным расчётчиком. Исправить ошибки до включения.
4. После отдельного разрешения на запись подготовить пустой следующий месяц
   с --next --apply до московской полуночи. Повторять перед каждой сменой месяца.
   С января включить community-points.timer (09, 24, 39, 54 мин). Запись за месяцы
   до января запрещена. Для поздних итогов прошлого месяца предусмотрен --previous.
   Контролировать код возврата и свежесть отдельно для каждого сообщества.
   Снимок community-rating-v2.0.0 (month:YYYY-MM, overall) заменяется целиком
   с проверкой предыдущей версии и чтением результата. При ошибке сверить документ
   перед повтором. Замена непустого зачёта пустым требует ручной проверки, в том
   числе при отмене последнего турнира. Устаревший снимок через 45 минут недоступен.
5. Для основного LK Communities взять свежий источник 147 через
   `npm run nodered:modular:pull-147 -- <workspace>`, проверить runtime, редактор
   и хеш. Собрать `node scripts/patch_community_points.mjs <workspace> <sha256>`.
   Локальный points.candidate.json меняет GET /lk/communities/:communityId/rating,
   /ranking, /players/:playerId/rating и /rating/monthly и имеющиеся алиасы.
   Семь функций, расширение catch и один новый Mongo read. Сверить граф и прогнать
   `POINTS_TEST_FLOW=<workspace>/input/source.flow.json node --test scripts/tests/communityPointsFlow.test.mjs`.
   Не импортировать весь файл поверх изменившегося рабочего потока.
6. После согласованного выпуска сверить данные ЛК1, личной детализации, топ-20
   и PNG ЦУП. Проверить пустой месяц и первый турнир, обычное сообщество и Лигу,
   переключение на «За всё время» и недоступность чужой закрытой таблицы.
   При откате синхронно вернуть предыдущие версии чтения ЦУП, функций Node-RED
   и бандлов ЛК1, остановить новый таймер. Сохранить снимки v2 для сверки.

### Помесячная таблица «Время на друзей» в ЛК1

С января 2027 года для официальной Лиги расчётчик читает также публикации GAME и
подтверждённые результаты связанных игр. Месяц игры определяется как в действующем
игровом зачёте по Москве. В поле `leagueGames` того же снимка хранятся ID,
отображаемое имя, безопасная ссылка на аватар, число игр, побед, поражений и
`gamesScore`. Необязательный массив `gameResults` содержит московскую дату каждой
зачётной игры, счёт по сетам и геймам со стороны игрока и вклад `points` в сумму
за месяц. Расчётчик вызывает `calculateGamesScore` для каждой игры с общим
количеством подтверждённых игр игрока за месяц. При 1–2 играх коэффициент равен
0,6, при 3–5 — 0,8, с шестой — 1. При изменении коэффициента меняются и вклады
прошлых игр этого месяца. Повторно умножать сумму на коэффициент не нужно.

Ответ c33fafb4f5484966 и клиент сверяют сумму вкладов в тысячных с `gamesScore`.
Нулевые и отрицательные значения допустимы. При отсутствии или расхождении
начислений сохраняются счёт матчей и месячный итог, в строках виден прочерк.
В старых снимках без результатов матчей доступна только сумма за игры.

Подробности отдельных игр доступны при выборе месяца только подтверждённым
участникам Лиги. В открытом рейтинге остальным читателям доступна сумма за игры.
Публичный топ и профиль детализацию игр не получают. Для закрытых сообществ
любой тип месячного зачёта v2 и профиль требуют подтверждённого членства
по ID из проверенного профиля. Переданный клиентом ID не подтверждает доступ.

Участники сопоставляются по ID. Если после пересчёта исчезает весь
игровой зачёт, расчётчик требует ручной проверки, как и для турниров.

Вкладки ЛК1 «Рейтинг Лиг», «Игры» и «Итоги Лиги» читают один снимок периода.
Итог равен tournamentScore + gamesScore, без нормирования и дополнительных весов.
Игрок с результатом в одной дисциплине участвует в общем зачёте. При равной сумме
учитываются первые места в турнирах за месяц, затем присваивается общее место.
В разделе «Игры» результаты Лиг на порядок не влияют. «Все время» использует
исторические компоненты v1. Публичный топ-20 и экспорт ЦУП остаются турнирными.

В патче `scripts/patch_community_points.mjs` изменены функции запроса и ответа
d76eb463cd34bdef и c33fafb4f5484966 для GET /lk/communities/:communityId/rating
и /ranking. После проверки доступа запрос с period=month, tab=tournaments,
points=month и pointsMonth=YYYY-MM читает точный ключ месяца. Срок свежести
текущего месяца остаётся 45 минут. Неверный или будущий месяц отклоняется.
Без pointsMonth прежние потребители не получают дополнительное поле.

После каждой смены месяца требуется завершить расчёт предыдущего месяца.
Проверить `run-community-points.sh --previous` без записи, затем в разрешённом
окне выполнить `--previous --apply`, сверить все сообщества и доступность архива.
Штатный таймер текущего месяца этот шаг не выполняет. До финального пересчёта
архив возвращает 503. Проверить на стенде совпадение месяца и очков в строке и
карточке, обычного участника, участника только игр и отказ доступа к закрытой Лиге.
При откате вернуть согласованные прежние версии читателя и расчётчика, сохранить
снимки. Исходный поток и points.candidate.json остаются вне Git.

### Персональная детализация для «Лиг» ЛК2

С января 2027 worker добавляет в снимок v2 отдельный массив `playerTournamentPoints`.
Идентификатор физического события берётся из факта до сортировки. В ответе используется
тот же UUID, что в `legacy-games-adapter` ЛК2. Публичные строки, таблицы дивизионов,
топ и формула рейтинга не меняются. Персональный итог за турнир включает участие,
разницу и бонус за место. Месячная надбавка в него не входит. `counted` сообщает,
вошёл ли результат в шесть лучших.

Запрос `GET /lk/communities/{id}/rating?period=month&tab=tournaments&points=month&pointsMonth=YYYY-MM&viewerPoints=1&clientId=…`
использует существующую авторизацию. Требуются подтверждённый профиль и единственная
активная запись участника с этим же ID. Ответ с `private, no-store` содержит только
`communityId, playerId, month, calculationVersion, updatedAt, results`. В каждом результате
передаются `tournamentId, start, place, diff, participation, placeBonus, total, counted`.
Прежние снимки без массива, устаревшие снимки и неоднозначные результаты дают 503.
Отсутствие результата в готовом массиве не означает нулевое начисление.

Для существующего графа v2 генератор `scripts/patch_community_points.mjs` принимает
последним аргументом `--viewer-only` после каталога проверенной исходной версии
и её SHA-256. Сверить изменение только функции ответа рейтинга. Для нового графа
персональная выдача встроена в обычный генератор. Обновить reader и worker в рамках
разрешённого выпуска и дождаться штатного обновления снимка. Закрытые месяцы автоматически
не пересчитываются. Откат читателя и worker на предыдущие версии не требует миграции.
Старый reader игнорирует отдельное поле, ЛК2 скрывает суммы без персонального ответа.
