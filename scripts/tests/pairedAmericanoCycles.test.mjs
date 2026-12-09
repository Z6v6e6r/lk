import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BSON, MongoClient } from 'mongodb';
import { buildTournamentAutoFinish } from '../patch_tournament_auto_finish.mjs';
import { AUTO_FINISH_NODES } from '../lib/tournamentAutoFinishNodes.mjs';
import { planTournamentAutoFinish } from '../lib/tournamentAutoFinish.mjs';
import { TOURNAMENT_WRITE_FIELDS } from '../lib/communityMonthlyFinalization.mjs';
import { patchTournamentResultsPersistence } from '../nodered_tournament_persistence_patch.mjs';
import { buildPairedAmericanoCycles } from '../patch_paired_americano_cycles.mjs';
import { createPairedAmericanoRounds, serializeAmericanoRounds } from '../../src/components/tournaments/americanoLab.ts';
import { readPairedAmericanoCycles, resolveTournamentLifecycleParams } from '../../src/components/tournaments/tournamentLifecycle.ts';

const read = name => readFileSync(new URL('../nodered_games_nodes/' + name + '.js', import.meta.url), 'utf8');
const monthlySource = name => readFileSync(new URL('../nodered_community_monthly_nodes/tournament_write_' + name + '.js', import.meta.url), 'utf8');
const recalculate = read('fn_tournament_recalculate')
  .replace('const body = msg.req?.body || {};', monthlySource('header').replace('MONTHLY_WRITE_FIELDS', JSON.stringify(TOURNAMENT_WRITE_FIELDS)) + '\nconst body = msg.req?.body || {};')
  .replace(/return msg;\s*$/, monthlySource('tail') + '\nreturn msg;');
const tab = { id: 'tab', type: 'tab', label: 'LK Tournaments' };
const node = (id, type, name, wires, extra) => ({ id, type, name, wires, z: tab.id, ...extra });
const createSource = node('create-http', 'http in', 'Create', [[AUTO_FINISH_NODES.prepare]], { url: '/lk/tournaments/americano' });
const resultsFind = node('find', 'mongodb4', 'Find tournament', [[AUTO_FINISH_NODES.write]]);
const resultsSource = node('results-http', 'http in', 'Results', [['find']], { url: '/lk/tournaments/americano/results' });
const flow = () => [
  tab, createSource, resultsSource, resultsFind,
  node('canonical-create', 'function', 'Canonical tournament creation', [[], [AUTO_FINISH_NODES.prepare]]),
  node(AUTO_FINISH_NODES.prepare, 'function', 'Prepare', [[AUTO_FINISH_NODES.ack], ['response']], { func: read('fn_tournament_prepare') }),
  node(AUTO_FINISH_NODES.ack, 'function', 'ACK', [['response']], { func: read('fn_tournament_save_ack') }),
  node(AUTO_FINISH_NODES.write, 'function', 'Recalculate ratings & totals', [['args-doc', 'response']], { func: recalculate }),
  node('args-doc', 'change', 'Mongo update doc', [['args']], { rules: [] }),
  node('args', 'function', 'Update tournament -> mongodb4 args', [['update']]),
  node('update', 'mongodb4', 'Update tournament', [], { collection: 'tournaments', operation: 'updateOne' }),
  node('response', 'http response', 'Response', []),
];

const persistence = structuredClone(flow());
patchTournamentResultsPersistence(persistence);
const baseline = buildTournamentAutoFinish(persistence);
const candidate = buildPairedAmericanoCycles(baseline);
const run = (flowNodes, id, message, Clock = Date) => new Function('msg', 'Date', flowNodes.find(node => node.id === id).func)(message, Clock);
const metadata = record => record.params.pairedAmericanoCycles;
const cloneDocument = value => BSON.deserialize(BSON.serialize(value));
const owner = { id: 'synthetic-organizer', customFields: [{ id: 'e17a32f3-65f7-47c5-bda1-33d79932c884', value: ['проводит турниры'] }] };
const headers = device => ({ authorization: 'Bearer fixture-' + device });
const request = (record, params, results = [], device = 'a') => ({
  payload: [cloneDocument(record)], req: { headers: headers(device), body: { tournamentId: record.tournamentId, results, params } },
});
const farLater = class extends Date {
  constructor(input) { super(input ?? '2026-12-10T00:00:00.000Z'); }
};
function fixture(tournamentId = 'synthetic-three-circles', pairCount = 4, courtCount = 2) {
  const pairAssignments = Array.from({ length: pairCount }, (_, index) => ['p' + (2 * index), 'p' + (2 * index + 1)]);
  const participants = pairAssignments.flat().map((id, i) => ({ id, name: 'Participant ' + i, rating: '3' }));
  const courts = Array.from({ length: courtCount }, (_, index) => 'Court ' + index);
  return { tournamentId, tournamentType: 'paired_americano', targetScore: 21, organizer: { id: 'untrusted' }, participants, courts,
    rounds: serializeAmericanoRounds(createPairedAmericanoRounds(participants, courts, pairAssignments)),
    params: { pairAssignments, pairedAmericanoMultipleCycles: true },
  };
}

function authorizedCreate(payload) {
  const [, profile, denied] = run(candidate, 'lk_paired_americano_create_auth', { payload, req: { headers: headers('a') } });
  assert.equal(denied, null);
  const [authorized] = run(candidate, 'lk_paired_americano_actor', { ...profile, payload: owner, statusCode: 200 });
  return run(candidate, AUTO_FINISH_NODES.prepare, authorized);
}
function prepareWrite(message, actor = owner) {
  const [legacy, profile, denied] = run(candidate, 'lk_paired_americano_results_auth', message);
  if (denied) return denied;
  if (legacy) return run(candidate, AUTO_FINISH_NODES.write, legacy, farLater);
  const [, authorized, rejected] = run(candidate, 'lk_paired_americano_actor', { ...profile, payload: actor, statusCode: 200 });
  return rejected || run(candidate, AUTO_FINISH_NODES.write, authorized, farLater);
}
function command(record, action, device) {
  return request(record, { pairedAmericanoCycleCommand: { action, expectedRevision: metadata(record).revision } }, [], device);
}
function scoresFor(rounds) {
  return rounds.flatMap(round => round.matches.map(match => ({ roundId: round.id, matchId: match.id, score1: 12, score2: 9 })));
}
function prepareScores(record, scoreRows) {
  return prepareWrite(request(record, { pairedAmericanoRevision: metadata(record).revision }, scoreRows));
}
const matchups = rounds => rounds.flatMap(round => round.matches.map(match =>
  [match.pair1.toSorted().join('+'), match.pair2.toSorted().join('+')].sort().join('/')));
const drawAndScores = rounds => rounds.map(({ id, index, byes, matches }) => ({
  id, index, byes,
  matches: matches.map(({ id, court, courtIndex, pair1, pair2, score1, score2 }) => ({
    id, court, courtIndex, pair1, pair2, score1, score2,
  })),
}));

test('patch requires the existing guarded graph and leaves the acknowledgement node intact', () => {
  assert.throws(() => buildPairedAmericanoCycles(flow()), /NOT_INSTALLED/);
  assert.throws(() => buildPairedAmericanoCycles(candidate), /ALREADY_INSTALLED/);
  assert.throws(() => buildPairedAmericanoCycles(buildTournamentAutoFinish(flow())), /PERSISTENCE_ACK_REQUIRED/);
  assert.throws(() => buildPairedAmericanoCycles(baseline.filter(node => node.id !== 'find')), /GRAPH_MISMATCH/);
  assert.deepEqual(candidate.find(node => node.id === AUTO_FINISH_NODES.ack), baseline.find(node => node.id === AUTO_FINISH_NODES.ack));
  assert.deepEqual(candidate.find(node => node.id === 'create-http').wires, [['lk_paired_americano_create_auth']]);
  assert.deepEqual(candidate.find(node => node.id === 'canonical-create').wires, [[], ['lk_paired_americano_create_auth']]);
  assert.throws(() => buildPairedAmericanoCycles(baseline.map(node =>
    node.id === 'canonical-create' ? { ...node, disabled: true } : node)), /GRAPH_MISMATCH/);
  assert.deepEqual(candidate.find(node => node.id === 'find').wires, [['lk_paired_americano_results_auth']]);
});

test('draw validation accepts odd pairs, limited courts and the two-pair repeat; it refuses altered schedules', () => {
  for (const [pairs, courts] of [[2, 1], [4, 2], [5, 2], [6, 2]]) {
    const payload = fixture('synthetic-draw', pairs, courts);
    const [create] = authorizedCreate(payload);
    assert.ok(create);
    assert.equal(new Set(matchups(payload.rounds)).size, pairs * (pairs - 1) / 2);
    assert.equal(create._tournamentLegacySuccessPayload.params.autoFinish.deadlineAt, null);
  }
  const invalid = fixture();
  invalid.rounds[0].matches[0].pair1 = invalid.rounds[0].matches[1].pair1;
  assert.equal(authorizedCreate(invalid)[1].payload.error, 'PAIRED_AMERICANO_INVALID_DRAW');
});

test('managed score/command requires an organizer or host, validates scores and keeps the mode server-owned', () => {
  const record = fixture();
  authorizedCreate(record);
  const unauthenticated = command(record, 'start_next');
  delete unauthenticated.req.headers;
  assert.equal(prepareWrite(unauthenticated).statusCode, 401);
  assert.equal(prepareWrite(command(record, 'start_next'), { id: 'outsider' }).statusCode, 403);
  assert.equal(prepareWrite(command(record, 'start_next')).payload.error, 'PAIRED_AMERICANO_CYCLE_INCOMPLETE');
  assert.equal(prepareScores(record, [{ ...scoresFor(record.rounds)[0], score1: 90 }]).statusCode, 422);
  const old = fixture();
  delete old.params.pairedAmericanoMultipleCycles;
  const legacy = prepareWrite(request(old, { pairedAmericanoCycles: { version: 1 } }, scoresFor(old.rounds)));
  assert.equal(legacy.payload.summary.status, 'completed');
  assert.equal(legacy.payload.params.pairedAmericanoCycles, undefined);
});

test('newer server revision wins in LK and a manual-only protocol is skipped by auto-finish', () => {
  const record = fixture();
  authorizedCreate(record);
  const scored = prepareScores(record, scoresFor(record.rounds)).payload;
  const older = { tournamentId: record.tournamentId, params: record.params };
  const newer = { tournamentId: record.tournamentId, params: scored.params };
  assert.equal(readPairedAmericanoCycles(resolveTournamentLifecycleParams(older, newer)).revision, 1);
  assert.equal(readPairedAmericanoCycles(resolveTournamentLifecycleParams(newer, older)).revision, 1);
  assert.equal(planTournamentAutoFinish({ ...record, params: scored.params }, Date.now(), '').reason, 'MANUAL_FINISH_ONLY');
});

test('resume requires a manually closed, unsynced protocol and restores the choice after a full circle', () => {
  const record = fixture();
  record.params.manualTournament = true;
  authorizedCreate(record);
  assert.equal(prepareWrite(command(record, 'resume')).payload.error, 'TOURNAMENT_NOT_CLOSED');
  const full = { ...record, ...prepareScores(record, scoresFor(record.rounds)).payload };
  const closed = { ...full, ...prepareWrite(command(full, 'finish')).payload };
  assert.equal(prepareWrite(command(closed, 'resume'), { id: 'outsider' }).statusCode, 403);
  assert.equal(prepareWrite(command({ ...closed, archived: true }, 'resume')).statusCode, 409);
  const automated = { ...closed, params: { ...closed.params, manualFinish: false } };
  assert.equal(prepareWrite(command(automated, 'resume')).payload.error, 'TOURNAMENT_NOT_CLOSED');
  const synced = { ...closed, params: { ...closed.params, syncStatus: ' Synced_Viva ' } };
  assert.equal(prepareWrite(command(synced, 'resume')).payload.error, 'TOURNAMENT_ALREADY_SYNCED');
  assert.equal(prepareWrite(request(closed, {
    pairedAmericanoRevision: metadata(closed).revision, resumeRequested: true,
  })).payload.error, 'TOURNAMENT_CLOSED');
  const mixed = command(closed, 'resume');
  mixed.req.body.results = scoresFor(closed.rounds);
  assert.equal(prepareWrite(mixed).statusCode, 422);

  const resumed = { ...closed, ...prepareWrite(command(closed, 'resume')).payload };
  assert.equal(metadata(resumed).phase, 'between_cycles');
  assert.equal(metadata(resumed).revision, metadata(closed).revision + 1);
  assert.deepEqual(resumed.rounds, closed.rounds);
  assert.equal(resumed.params.localStatus, 'draft');
  assert.equal(resumed.params.manualFinish, false);
  assert.equal(resumed.params.finishedAt, null);
  assert.equal(resumed.summary.finished, false);
  assert.ok(prepareWrite(command(resumed, 'start_next')).mongoUpdate);
  assert.ok(prepareWrite(command(resumed, 'finish')).mongoUpdate);
});

const uri = process.env.PAIRED_AMERICANO_TEST_MONGO_URI;
test('Mongo: three circles, concurrent starts and resumes, committed scores and final ranking boundary', { skip: !uri }, async t => {
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/);
  const options = { serverSelectionTimeoutMS: 3000 };
  const a = new MongoClient(uri, options);
  const b = new MongoClient(uri, options);
  await Promise.all([a.connect(), b.connect()]);
  const name = 'paired_americano_test_' + process.pid;
  const db = a.db(name);
  t.after(async () => { await db.dropDatabase(); await Promise.all([a.close(), b.close()]); });
  const firstDevice = db.collection('tournaments');
  const secondDevice = b.db(name).collection('tournaments');
  const routeUpdate = (store, message) => {
    const [prepared] = run(persistence, 'a73c590f8f001001', message);
    assert.ok(prepared, JSON.stringify(message.payload));
    const args = run(persistence, 'args', { query: prepared.mongoQuery, mongoUpdate: prepared.mongoUpdate });
    const [filter, update, mongoOptions] = args.payload;
    return store.updateOne(filter, update, mongoOptions).then(ack =>
      run(persistence, 'a73c590f8f001002', { _tournamentResponse: prepared.payload, payload: ack }));
  };
  const id = 'synthetic-three-circles';
  const create = authorizedCreate(fixture(id))[0];
  const created = await firstDevice.updateOne(create.payload[0], create.payload[1], { upsert: true });
  assert.equal(created.upsertedCount, 1);
  const createAck = run(candidate, AUTO_FINISH_NODES.ack, { ...create, payload: created });
  assert.equal(createAck.payload.params.pairedAmericanoCycles.phase, 'playing');
  const readback = store => store.findOne({ tournamentId: id });
  let first = await readback(firstDevice);
  assert.equal(first.organizer.id, owner.id);
  assert.equal(first.params.autoFinish.deadlineAt, null);
  const seed = matchups(first.rounds).sort();
  for (let circle = 1; circle <= 3; circle++) {
    first = await readback(firstDevice);
    assert.equal(metadata(first).number, circle);
    const from = (circle - 1) * metadata(first).roundsPerCycle;
    const active = first.rounds.slice(from);
    assert.deepEqual(matchups(active).sort(), seed);
    if (circle > 1) assert.ok(matchups([first.rounds[from - 1]]).every(match => !matchups([active[0]]).includes(match)));
    const scoreRows = scoresFor(active);
    for (const score of scoreRows) {
      const current = await readback(firstDevice);
      const ack = await routeUpdate(firstDevice, prepareScores(current, [score]));
      assert.equal(ack.statusCode, 200, JSON.stringify(ack.payload));
      const other = await readback(secondDevice);
      assert.equal(other.rounds.find(round => round.id === score.roundId).matches.find(match => match.id === score.matchId).score1, 12);
    }
    const [snapshotA, snapshotB] = await Promise.all([readback(firstDevice), readback(secondDevice)]);
    assert.equal(metadata(snapshotA).phase, 'between_cycles');
    assert.equal(metadata(snapshotA).completedCycles, circle);
    assert.equal(snapshotA.summary.status, 'in_progress');
    if (circle === 3) break;
    const retry = command(snapshotB, 'start_next', 'b');
    const [left, right] = await Promise.all([
      routeUpdate(firstDevice, prepareWrite(command(snapshotA, 'start_next', 'a'))),
      routeUpdate(secondDevice, prepareWrite(cloneDocument(retry))),
    ]);
    assert.deepEqual([left.statusCode, right.statusCode].sort(), [200, 409]);
    const readByLoser = await readback(left.statusCode === 409 ? firstDevice : secondDevice);
    assert.equal(metadata(readByLoser).number, circle + 1);
    assert.equal(readByLoser.rounds.length, (circle + 1) * metadata(readByLoser).roundsPerCycle);
    assert.equal(new Set(readByLoser.rounds.flatMap(round => round.matches.map(match => match.id))).size, (circle + 1) * seed.length);
    retry.payload = [readByLoser];
    assert.equal(prepareWrite(retry).payload.error, 'PAIRED_AMERICANO_REVISION_CHANGED');
  }
  const completed = await readback(firstDevice);
  const end = command(completed, 'finish', 'b');
  assert.equal((await routeUpdate(secondDevice, prepareWrite(cloneDocument(end)))).statusCode, 200);
  const stopped = await readback(firstDevice);
  assert.equal(metadata(stopped).completedCycles, 3);
  assert.equal(metadata(stopped).phase, 'finished');
  assert.equal(stopped.summary.completedMatches, 18);
  assert.equal(stopped.summary.status, 'completed');
  assert.ok(stopped.standings.every(row => row.matchesPlayed === 9));
  end.payload = [stopped];
  assert.ok(!prepareWrite(end).mongoUpdate);

  const otherId = 'synthetic-partial-stop';
  const partialCreate = authorizedCreate(fixture(otherId))[0];
  await firstDevice.updateOne(partialCreate.payload[0], partialCreate.payload[1], { upsert: true });
  const partialRead = () => firstDevice.findOne({ tournamentId: otherId });
  const initial = await partialRead();
  await routeUpdate(firstDevice, prepareScores(initial, scoresFor(initial.rounds)));
  await routeUpdate(firstDevice, prepareWrite(command(await partialRead(), 'start_next')));
  const current = await partialRead();
  const partialScore = scoresFor(current.rounds.slice(metadata(current).roundsPerCycle))[0];
  await routeUpdate(firstDevice, prepareScores(current, [partialScore]));
  await routeUpdate(firstDevice, prepareWrite(command(await partialRead(), 'finish')));
  const partial = await partialRead();
  assert.equal(metadata(partial).completedCycles, 1);
  assert.equal(partial.summary.completedMatches, 6);
  assert.equal(partial.rounds.find(round => round.id === partialScore.roundId).matches[0].score1, 12);
  assert.ok(partial.standings.every(row => row.matchesPlayed === 3));

  const [resumeA, resumeB] = await Promise.all([
    routeUpdate(firstDevice, prepareWrite(command(partial, 'resume', 'a'))),
    routeUpdate(secondDevice, prepareWrite(command(partial, 'resume', 'b'))),
  ]);
  assert.deepEqual([resumeA.statusCode, resumeB.statusCode].sort(), [200, 409]);
  const open = await partialRead();
  assert.equal(metadata(open).phase, 'playing');
  assert.equal(metadata(open).revision, metadata(partial).revision + 1);
  assert.deepEqual(drawAndScores(open.rounds), drawAndScores(partial.rounds));
  assert.equal(open.summary.completedMatches, 7);
  assert.equal(open.params.autoFinish.deadlineAt, null);
  assert.equal(open.params.autoFinish.session, partial.params.autoFinish.session);
  assert.equal(open.params.autoFinish.reason, undefined);
  assert.equal(open.params.autoFinish.processedAt, undefined);
  assert.equal(prepareWrite(command(open, 'resume')).payload.error, 'TOURNAMENT_NOT_CLOSED');
  assert.equal(prepareScores(open, scoresFor(open.rounds.slice(0, 1))).statusCode, 422);
  const secondScores = scoresFor(open.rounds.slice(metadata(open).roundsPerCycle));
  assert.equal((await routeUpdate(secondDevice, prepareScores(open, secondScores.slice(1)))).statusCode, 200);
  const ready = await partialRead();
  assert.equal(metadata(ready).phase, 'between_cycles');
  assert.equal(metadata(ready).completedCycles, 2);
  assert.equal((await routeUpdate(firstDevice, prepareWrite(command(ready, 'finish')))).statusCode, 200);
  const finishedAgain = await partialRead();
  assert.equal(finishedAgain.summary.finished, true);
  assert.deepEqual(finishedAgain.rounds, ready.rounds);
});
