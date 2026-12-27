import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const read = (path) => fs.readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
function load(path, deps = {}) {
  const source = read(path).replaceAll('import.meta.env', '({})');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const exports = {};
  new Function('exports', 'require', compiled)(exports, (id) => {
    if (id in deps) return deps[id];
    if (id === 'react/jsx-runtime') return require(id);
    throw Error(`Unmocked dependency: ${id}`);
  });
  return exports;
}

const FIELD_IDS = {
  vivaPadelLevel: '9018d922-6427-41a6-9ac0-4a2c0440eb8a',
  lkPadelLevel: 'f9790818-25fd-4b73-a781-79c02720727d',
  lkPadelLevelNumeric: 'eabfe27b-3f72-4496-9185-1a2ec6e6465e',
  tournamentsAccess: 'e17a32f3-65f7-47c5-bda1-33d79932c884',
};
const profileLevel = load('utils/profileLevel.ts', {
  './customFields': { CUSTOM_FIELD_IDS: FIELD_IDS, getLetterGrade: () => 'C' },
});

const rated = { clientId: 'player-1', source: 'CUP_CANONICAL', status: 'RATED', ratingNumeric: 3.2, rating: 'C' };
const profile = {
  id: 'player-1',
  customFields: [
    { id: FIELD_IDS.vivaPadelLevel, value: ['D'] },
    { id: FIELD_IDS.lkPadelLevel, value: ['D'] },
    { id: FIELD_IDS.lkPadelLevelNumeric, value: ['1.5'] },
    { id: FIELD_IDS.tournamentsAccess, value: ['проводит турниры'] },
  ],
};

test('a valid CUP rating replaces the retired Viva level fields on the profile', () => {
  const level = profileLevel.cupProfileLevelFromResponse('player-1', { ok: true, items: [rated] }, 200);
  assert.equal(level.status, 'RATED');
  assert.equal(level.ratingNumeric, 3.2);
  const merged = profileLevel.withCupProfileLevel(profile, level);
  assert.equal(merged.level.source, 'CUP_CANONICAL');
  assert.equal(merged.level.ratingNumeric, 3.2);
  const levelFields = merged.customFields.filter((field) => [FIELD_IDS.lkPadelLevel, FIELD_IDS.lkPadelLevelNumeric].includes(field.id));
  assert.equal(levelFields.find((field) => field.id === FIELD_IDS.lkPadelLevel)?.value[0], 'C');
  assert.equal(levelFields.find((field) => field.id === FIELD_IDS.lkPadelLevelNumeric)?.value[0], '3.2');
  assert.equal(merged.customFields.some((field) => field.id === FIELD_IDS.vivaPadelLevel), false);
  assert.equal(merged.customFields.find((field) => field.id === FIELD_IDS.tournamentsAccess)?.value[0], 'проводит турниры');
});

test('missing, conflicting or foreign CUP snapshots never leave the Viva level displayed', () => {
  for (const [status, payload, expected] of [
    [409, { ok: false }, 'CONFLICT'],
    [200, { ok: true, items: [] }, 'UNAVAILABLE'],
    [200, { ok: true, items: [rated] }, 'UNAVAILABLE'],
    [200, { ok: true, items: [{ ...rated, ratingNumeric: 7.5 }] }, 'UNAVAILABLE'],
  ]) {
    const level = profileLevel.cupProfileLevelFromResponse('another-player', payload, status);
    const merged = profileLevel.withCupProfileLevel(profile, level);
    assert.equal(merged.level.status, expected);
    assert.equal(merged.customFields.some((field) => field.id === FIELD_IDS.lkPadelLevel), false);
    assert.equal(merged.customFields.some((field) => field.id === FIELD_IDS.lkPadelLevelNumeric), false);
  }
});

test('a confirmed unrated CUP identity is preserved without a fabricated grade', () => {
  const level = profileLevel.cupProfileLevelFromResponse('player-1', { ok: true, items: [{ clientId: 'player-1', source: 'CUP_CANONICAL', status: 'UNRATED', ratingNumeric: null, rating: null }] }, 200);
  assert.equal(level.status, 'UNRATED');
  const merged = profileLevel.withCupProfileLevel(profile, level);
  assert.equal(merged.customFields.some((field) => field.id === FIELD_IDS.lkPadelLevel), false);
});

test('apiFetchProfile attaches the CUP level for ordinary profile reads and updates never write the retired fields', () => {
  const source = read('utils/apiClient.ts');
  assert.match(source, /if \(!CLUB_ON_SITE_BOOKING\) return attachCupProfileLevel\(profile, signal\);/);
  const attach = source.slice(source.indexOf('async function attachCupProfileLevel'), source.indexOf('export async function apiFetchProfile'));
  assert.match(attach, /\/lk\/games\/ratings\/me/);
  assert.match(attach, /withCupProfileLevel\(result\.data, level\)/);
  const admission = source.slice(source.indexOf('export async function apiFetchAdmissionProfile'), source.indexOf('export async function apiUpdateProfile'));
  assert.match(admission, /if \(!CLUB_ON_SITE_BOOKING\) return result;/);
  const update = source.slice(source.indexOf('export async function apiUpdateProfile'), source.indexOf('export async function apiSaveVivaRegistrationName'));
  assert.match(update, /RETIRED_PROFILE_LEVEL_FIELD_IDS/);
  assert.match(update, /JSON\.stringify\(safeData\)/);
});

// Run the actual request and enrichment functions without opening a network connection.
function levelClient(request, readAuthToken = () => 'session', club = false, runtime = {}) {
  function functions(path, names) {
    const file = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);
    return file.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name.text))
      .map(node => node.getText(file).replace(/^export /, '')).join('\n');
  }
  const source = [
    'const pendingLevelLists = new Set();',
    functions('utils/apiClient.ts', ['apiSaveOnboardingLevel', 'apiFetchPadelLiveRatings', 'canonicalPlayerLevels', 'hydratePadelGameLevels', 'isRecord']),
    functions('utils/communityApi.ts', ['hydrateCommunityLevels', 'normalizeCommunityMember', 'normalizeRole',
      'normalizeMembershipStatus', 'normalizePhone', 'pickString', 'toTrimmedString', 'toNumeric']),
    functions('components/cabinet/CommunitiesSection.tsx', ['getLevelScoreFromProfile']),
  ].join('\n');
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function('request', 'readAuthToken', 'CLUB_ON_SITE_BOOKING', 'getServ2Origin', 'callerBuild', 'performance', 'AbortSignal', js +
    '\nreturn {apiSaveOnboardingLevel, canonicalPlayerLevels, apiFetchPadelLiveRatings, hydratePadelGameLevels, hydrateCommunityLevels, normalizeCommunityMember, getLevelScoreFromProfile};'
  )(request, readAuthToken, club, () => 'https://fixture.invalid', runtime.callerBuild ?? (() => 'UNKNOWN'),
    runtime.performance ?? performance, runtime.AbortSignal ?? AbortSignal);
}
const response = items => ({ status: 200, data: { ok: true, items } });

test('ratings use authenticated batches of up to 100 unique IDs without profile data', async () => {
  const calls = [];
  const client = levelClient(async (path, options) => {
    assert.equal(path, '/lk/games/ratings/live?lkLevelBuild=unknown&lkLevelRead=refresh');
    assert.equal(options.auth, true);
    assert.equal(options.retries, 0);
    assert.equal(options.sessionCurrent(), true);
    assert.equal(options.redirect, 'error');
    const { players } = JSON.parse(options.body);
    calls.push(players);
    return response(players.map(player => ({ ...rated, ...player })));
  });
  const ids = Array.from({ length: 101 }, (_, i) => ({ clientId: 'player-' + i }));
  const result = await client.apiFetchPadelLiveRatings([
    { clientId: ' player-0 ', name: 'fixture', phone: 'private', rating: 'B', ratingNumeric: 5 },
    ...ids, { phone: 'private' }, { clientId: 'bad id' }, { clientId: 'a'.repeat(129) },
  ]);
  assert.deepEqual(calls, [ids.slice(0, 100), ids.slice(100)]);
  assert.equal(result.data.length, 101);
});

test('rosters and communities replace stale data only from the same authorized CUP response', async () => {
  const roster = [{ organizer: { id: 'player-1', rating: 'A' }, participants: [{ id: 'unrated', ratingNumeric: 5 }],
    waitlist: [{ id: 'old', rating: 'A' }, { id: 'missing', ratingNumeric: 6 }] }];
  const client = levelClient(async () => response([
    rated, { ...rated, clientId: 'other' }, { ...rated, clientId: 'old', source: 'other' },
    { ...rated, clientId: 'unrated', status: 'UNRATED', rating: null, ratingNumeric: null },
  ]));
  const [game] = await client.hydratePadelGameLevels(roster, 'session');
  assert.equal(game.organizer.ratingNumeric, 3.2);
  assert.equal(game.participants[0].ratingNumeric, null);
  assert.equal(game.waitlist[0].rating, null);
  assert.equal(game.waitlist[1].ratingNumeric, null);
  const rows = await client.apiFetchPadelLiveRatings([{ clientId: 'unrated' }]);
  assert.deepEqual(rows.data.map(r => [r.clientId, r.rating]), [['unrated', null]]);
  const member = client.normalizeCommunityMember({ id: 'missing', name: 'fixture' });
  assert.equal(member.levelLabel, '—');
  assert.equal(member.levelScore, 0);
  const [community] = await client.hydrateCommunityLevels([{ members: [game.organizer, { ...member, levelScore: 5 }] }], 'session');
  assert.deepEqual(community.members.map(m => [m.levelScore, m.levelLabel]), [[3.2, 'C'], [0, '—']]);
  for (const n of [null, 1, 3.75, 6.75, 7]) {
    assert.equal(client.getLevelScoreFromProfile({ level: { ...rated, ratingNumeric: n } }), n);
  }
  const club = levelClient(() => assert.fail('club must not call live'), () => 'session', true);
  assert.equal(await club.hydratePadelGameLevels(roster, 'session'), roster);
});

test('levels fail closed on missing or changed session, 401, duplicate, conflict and invalid values', async () => {
  const players = [{ clientId: rated.clientId }];
  let session = null;
  let calls = 0;
  const client = levelClient(async () => { calls++; session = 'new'; return response([rated]); }, () => session);
  assert.equal((await client.apiFetchPadelLiveRatings(players)).status, 401);
  session = 'old';
  await client.hydrateCommunityLevels([{ members: [{ id: rated.clientId }] }], 'previous');
  assert.equal(calls, 0);
  assert.deepEqual((await client.apiFetchPadelLiveRatings(players)).data, []);
  assert.equal(calls, 1);
  for (const result of [{ error: { status: 401 }, status: 401 }, response([rated, rated]),
    response([{ ...rated, status: 'CONFLICT' }]), response([{ ...rated, ratingNumeric: 7.5 }]),
    response([{ ...rated, ratingNumeric: '3.2' }]), response([{ ...rated, clientId: 'foreign' }])]) {
    assert.deepEqual((await levelClient(async () => result).apiFetchPadelLiveRatings(players)).data, []);
  }
});

test('concurrent display subsets share work, never completed responses or a different session', async () => {
  let session = 'one';
  const calls = [];
  const client = levelClient((_, options) => new Promise(resolve => {
    const { players } = JSON.parse(options.body);
    calls.push(() => resolve(response(players.map(p => ({ ...rated, ...p })))));
  }), () => session);
  const read = ids => client.canonicalPlayerLevels(ids, session);
  const first = read(['a', 'b', 'a']);
  const same = read([' b ', 'a']);
  const other = read(['b']);
  const disjoint = read(['c']);
  assert.equal(calls.length, 2);
  calls[1]();
  assert.deepEqual([...(await disjoint).keys()], ['c']);
  session = 'two';
  const next = read(['a', 'b']);
  assert.equal(calls.length, 3);
  calls[0]();
  assert.equal((await first).size, 0);
  assert.equal((await same).size, 0);
  assert.equal((await other).size, 0);
  const shared = read(['b', 'a']);
  assert.equal(calls.length, 3);
  calls[2]();
  assert.equal((await next).size, 2);
  assert.equal((await shared).size, 2);
  const fresh = read(['a', 'b']);
  assert.equal(calls.length, 4);
  calls[3]();
  await fresh;
});

test('a failed display request is removed, and manual refresh never joins the pending read', async () => {
  let count = 0;
  const client = levelClient(async () => {
    if (++count === 1) throw Error('unavailable');
    return response([rated]);
  });
  const read = () => client.canonicalPlayerLevels([rated.clientId], 'session');
  await assert.rejects(read(), /unavailable/);
  const [a, b, manual] = await Promise.all([read(), read(), client.apiFetchPadelLiveRatings([rated])]);
  assert.equal(count, 3);
  assert.equal(a.size, 1);
  assert.equal(b.size, 1);
  assert.equal(manual.data.length, 1);
});

test('a card shares an in-flight list read and gets only its own players', async () => {
  const calls = [];
  const client = levelClient((_, options) => new Promise(resolve => {
    const { players } = JSON.parse(options.body);
    calls.push(() => resolve(response(players.map(p => ({ ...rated, ...p })))));
  }));
  const full = client.canonicalPlayerLevels(['a', 'b'], 'session');
  const subset = client.canonicalPlayerLevels(['b'], 'session');
  const card = client.canonicalPlayerLevels(['b'], 'session', 'refresh');
  assert.equal(calls.length, 1);
  calls[0]();
  assert.deepEqual([...(await card).keys()], ['b']);
  assert.deepEqual([...(await subset).keys()], ['b']);
  assert.equal((await full).size, 2);
});

test('reject malformed credentials before dispatch and stop a multi-batch read on HTTP 401', async () => {
  let session = 'Bearer already-prefixed';
  let calls = 0;
  const client = levelClient(async () => {
    calls++;
    return { status: 401, error: { status: 401, message: 'expired' } };
  }, () => session);
  for (const token of ['Bearer already-prefixed', 'a b', 'a\nb', 'a\tb', 'a\u007fb']) {
    session = token;
    assert.equal((await client.apiFetchPadelLiveRatings([rated])).status, 401);
  }
  assert.equal(calls, 0);
  session = 'valid.session';
  const players = Array.from({ length: 101 }, (_, i) => ({ clientId: 'player-' + i }));
  assert.equal((await client.apiFetchPadelLiveRatings(players)).status, 401);
  assert.equal(calls, 1);
});

test('list and refresh survive a four-second reader, no nearly expired tail request', async () => {
  const budgets = [], paths = [];
  let now = 0, elapsed = 4100;
  const build = 'd'.repeat(40);
  const client = levelClient(async (path, options) => {
    paths.push(path);
    now += elapsed;
    return response(JSON.parse(options.body).players.map(p => ({ ...rated, ...p })));
  }, undefined, false, {
    callerBuild: () => build,
    performance: { now: () => now },
    AbortSignal: { timeout(ms) { budgets.push(ms); return { aborted: false }; } },
  });
  assert.equal((await client.canonicalPlayerLevels([rated.clientId], 'session')).size, 1);
  assert.equal((await client.apiFetchPadelLiveRatings([rated])).status, 200);
  elapsed = 5450;
  const players = Array.from({ length: 101 }, (_, i) => ({ clientId: 'player-' + i }));
  const result = await client.apiFetchPadelLiveRatings(players);
  assert.equal(result.status, 504);
  assert.deepEqual(result.data, []);
  assert.deepEqual(budgets, [6000, 6000, 6000]);
  assert.deepEqual(paths, ['list', 'refresh', 'refresh'].map(mode =>
    '/lk/games/ratings/live?lkLevelBuild=' + build + '&lkLevelRead=' + mode));
});

test('diagnostic query never includes arbitrary runtime input or credentials', async () => {
  const client = levelClient(async path => {
    assert.equal(path, '/lk/games/ratings/live?lkLevelBuild=unknown&lkLevelRead=refresh');
    return response([rated]);
  }, () => 'synthetic', false, { callerBuild: () => 'unknown&extra=value' });
  assert.equal((await client.apiFetchPadelLiveRatings([rated], 'list&extra=value')).status, 200);
});

test('ordinary first assignment never retries a 503, club and tournament policies stay separate', async () => {
  for (const [club, source, retries, stop] of [[false, undefined, 1, true], [true, undefined, 1, false], [false, 'tournament_start', 0, false]]) {
    const client = levelClient(async (path, options) => {
      assert.ok(path.endsWith('/lk/onboarding/level'));
      assert.ok(options.auth && options.sessionCurrent());
      assert.equal(options.retries, retries);
      assert.equal(options.nonRetryableStatuses.includes(503), stop);
      return { data: null, status: 503, error: { status: 503, raw: { error: 'LEVEL_ONBOARDING_BUSY' } } };
    }, () => 'session', club);
    const result = await client.apiSaveOnboardingLevel({ clientId: 'player', source, levelNumeric: 3 });
    assert.equal(result.error.raw.error, 'LEVEL_ONBOARDING_BUSY');
  }
});

function gameClient(request, readAuthToken = () => 'current', club = false) {
  const file = ts.createSourceFile('client.ts', read('utils/apiClient.ts'), ts.ScriptTarget.Latest, true);
  const names = ['apiFetchPadelGameRecord', 'apiFetchProfile', 'attachCupProfileLevel', 'apiFetchAdmissionProfile', 'apiUpdateProfile', 'isRecord'];
  const source = file.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name.text))
    .map(node => node.getText(file).replace(/^export /, '')).join('\n');
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const deps = {
    ...profileLevel, request, readAuthToken, CLUB_ON_SITE_BOOKING: club,
    LEGACY_ROSTER_BRIDGE_ENABLED: true, rosterViewer: Symbol('viewer'),
    generateRosterCommandIdempotencyKey: () => 'fixture', parseDispatched: () => null,
    getServ2Origin: () => 'https://fixture.invalid', vivaProfilePath: '/profile', normalizePadelGameRecord: v => v,
  };
  return new Function(...Object.keys(deps), js + '\nreturn {apiFetchPadelGameRecord, apiFetchProfile, apiFetchAdmissionProfile, apiUpdateProfile, rosterViewer};')(...Object.values(deps));
}

test('fresh payment read and MY_ROSTER keep the write snapshot without any level request', async () => {
  const calls = [];
  const previous = { id: profile.id, status: 'PENDING', rating: 'B', ratingNumeric: 4.1 };
  const game = { id: 'game', participants: [{ id: 'peer', rating: 'A' }], waitlist: [previous],
    metadata: { canonicalRosterProjection: {} } };
  const client = gameClient(async (path, options) => {
    calls.push(path);
    if (path === '/lk/games/game') {
      assert.equal(options.cache, 'no-store');
      assert.equal(options.retries, 0);
      return { data: game, status: 200 };
    }
    assert.equal(JSON.parse(options.body).command, 'MY_ROSTER');
    return { data: { legacyGameId: 'game', clientId: profile.id, userId: 'viewer', waiting: true }, status: 200 };
  });
  const { data } = await client.apiFetchPadelGameRecord('game', { cache: 'no-store', retries: 0 });
  assert.deepEqual(calls, ['/lk/games/game', '/lk/games/game/roster-command']);
  assert.equal(data[client.rosterViewer].waiting, true);
  assert.equal(data.participants[0].rating, 'A');
  const { membershipLevel } = load('components/games/membershipLevel.ts');
  const unavailable = { rating: null, ratingNumeric: null };
  const confirmed = { id: profile.id, status: 'CONFIRMED', ...membershipLevel(profile.id, data, unavailable) };
  assert.deepEqual(confirmed, { ...previous, status: 'CONFIRMED' });
  assert.deepEqual(membershipLevel('other', data, unavailable), unavailable);
  assert.deepEqual(membershipLevel(profile.id, data, rated), { rating: 'C', ratingNumeric: 3.2 });
  assert.deepEqual(data.waitlist, [previous]);
});

test('identity is ready before CUP, only admission waits for the verified level', async () => {
  let complete;
  const slow = new Promise(resolve => { complete = resolve; });
  let calls = 0, session = 'one';
  const client = gameClient(async path => {
    if (path === '/profile') return { status: 200, data: profile };
    assert.equal(path, '/lk/games/ratings/me');
    calls++;
    return slow;
  }, () => session);
  const result = await client.apiFetchProfile(undefined, { identityOnly: true });
  assert.equal(calls, 0);
  assert.equal(result.data.level.status, 'UNAVAILABLE');
  assert.deepEqual(result.data.customFields, profile.customFields.slice(-1));
  let early, admitted = false;
  const ordinary = client.apiFetchProfile(undefined, { onIdentity: p => { early = p; } });
  const admission = client.apiFetchAdmissionProfile(new AbortController().signal).then(r => { admitted = true; return r; });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(early, result.data);
  assert.equal(admitted, false);
  assert.equal(calls, 2);
  complete(response([rated]));
  assert.equal((await ordinary).data.level.ratingNumeric, 3.2);
  assert.equal((await admission).data.level.ratingNumeric, 3.2);
  const stale = client.apiFetchProfile(undefined, { identityOnly: true });
  session = 'two';
  assert.equal((await stale).status, 409);
});

test('club identity, failed admission, and PATCH never return a provider rating', async () => {
  const client = gameClient(async (path, options) => {
    if (path === '/profile') {
      if (options.method === 'PATCH') assert.deepEqual(JSON.parse(options.body), { customFields: profile.customFields.slice(-1) });
      return { status: 200, data: { ...profile, level: rated, rating: "A", ratingNumeric: 6, levelLabel: "A" } };
    }
    return { status: 503, error: { message: 'unavailable' } };
  }, undefined, true);
  for (const result of [await client.apiFetchProfile(undefined, { clubLevel: false }),
    await client.apiFetchProfile(), await client.apiUpdateProfile({ customFields: profile.customFields }),
    await client.apiFetchAdmissionProfile(new AbortController().signal)]) {
    assert.equal(result.data.level.status, 'UNAVAILABLE');
    for (const key of ['rating', 'ratingNumeric', 'levelLabel']) assert.equal(key in result.data, false);
    assert.deepEqual(result.data.customFields, profile.customFields.slice(-1));
  }
});
