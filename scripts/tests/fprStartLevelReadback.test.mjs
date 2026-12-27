import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { bindTournamentAudit, patchCupOnlyLevels } from '../patch_cup_only_player_levels.mjs';

const run = (file, msg) => new Function('msg', readFileSync(new URL('../nodered_' + file + '.js', import.meta.url), 'utf8'))(msg);
const validate = msg => run('onboarding_nodes/fn_onboarding_level_validate', msg);
const respond = msg => run('onboarding_nodes/fn_onboarding_level_build_response', msg);
const body = { source: 'tournament_start', clientId: 'player', changedById: 'host', levelNumeric: '3.20000' };
function authorize(host = true, overrides = {}) {
  const source = readFileSync(new URL('../nodered_reference_nodes/player_level/authorize.js', import.meta.url), 'utf8');
  return new Function('msg', bindTournamentAudit(source))({
    statusCode: 200, responseUrl: 'https://api.vivacrm.ru/end-user/api/v1/iSkq6G/profile',
    payload: { id: 'host', customFields: host ? [
      { id: 'e17a32f3-65f7-47c5-bda1-33d79932c884', value: ['проводит турниры'] },
    ] : [] },
    _cupLevel: { operation: 'fprMirror', body: { ...body, ...overrides } },
  });
}

test('authorized tournament change keeps audit and never claims a Viva projection', () => {
  const [, , bound] = authorize(true, { nextRating: 6 });
  const [validated] = validate(bound);
  const [log, audit, response] = respond(validated);
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.ok, true);
  assert.deepEqual(response.payload.updatedFields, []);
  for (const msg of [log, audit, response]) {
    assert.equal(msg.payload.projectionStatus, 'NOT_REQUIRED');
    assert.equal(msg._authorizedTournamentLevel, undefined);
  }
  assert.equal(audit.payload.changedBy.id, 'host');
  assert.equal(audit.payload.rating.next, 3.2);
  assert.deepEqual(audit.payload.vivaResult, []);
});

test('missing permission, a forged body, or a stale actor, client or value fails closed', () => {
  assert.equal(authorize(false)[1].statusCode, 403);
  assert.equal(authorize(true, { changedById: 'other' })[1].statusCode, 403);
  const [forged] = validate({ payload: { ...body, _authorizedTournamentLevel: { actorId: 'host' } } });
  assert.equal(respond(forged)[2].statusCode, 403);
  for (const edit of [{ changedById: 'other' }, { clientId: 'other' }, { levelNumeric: '5' }]) {
    const [, , bound] = authorize();
    Object.assign(bound.payload, edit);
    const [validated] = validate(bound);
    const [log, audit, response] = respond(validated);
    assert.equal(log, null);
    assert.equal(audit, null);
    assert.equal(response.statusCode, 403);
  }
});

test('legacy routes cannot read, echo, cache or write a provider level', () => {
  const player = { id: 'fixture', rating: 'A', ratingNumeric: 6, level: 6, customFields: [{}] };
  const msg = { payload: { ...player, client: player } };
  const [participant, http] = run('tournament_participants_nodes/fn_build_client_request_v2', msg);
  assert.equal(http, null);
  assert.deepEqual(participant.payload.client, { id: 'fixture' });
  assert.equal(participant.payload.rating, null);
  assert.equal(participant.payload.level, undefined);
  const [token, unavailable] = run('games_nodes/fn_live_ratings_validate', { payload: { players: [player] } });
  assert.equal(token, null);
  assert.equal(unavailable.statusCode, 503);
  assert.deepEqual(unavailable.payload.items, []);
  assert.equal(run('games_nodes/fn_live_ratings_parse', { _livePlayer: player, payload: player }).payload.ratingNumeric, null);
  for (const name of ['prepare', 'authorize', 'result']) {
    assert.equal(run('onboarding_nodes/fn_tournament_level_readback_' + name, { payload: player }), null);
  }
  assert.throws(() => patchCupOnlyLevels('[]', '0'.repeat(64)), /hash mismatch/);
});
