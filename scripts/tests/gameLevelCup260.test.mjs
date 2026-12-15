import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { gameAdmission, readGamePolicy } from '../lib/gameLevelChannels.mjs';
import { levelGameReadRule } from '../nodered_level_game_nodes/rule.js';

test('reject ambiguous formats, partial ranges and missing channel credentials', async () => {
  assert.equal(levelGameReadRule({ minRating: 3 }), null);
  assert.equal(levelGameReadRule({ levelRestriction: {}, minRating: 3, maxRating: 4 }), null);
  assert.deepEqual(levelGameReadRule({ minRating: 'C', maxRating: 'B' }).rule,
    { schemaVersion: 1, minLevel: 3, maxLevel: 4.7 });
  await assert.rejects(readGamePolicy({ expected: { tenantId: 'test', revision: 1, corridor: { lowerOffset: 0, upperOffset: 0 } } }));
});

// Use a clean ph-admin #260 source export. No DB, payment, Viva or HTTP write.
// Only the transport and data repositories are substituted.
test('LK #658 ↔ CUP #260 two-channel D04 / D05 contract', { skip: !process.env.CUP_GAME_FIXTURE }, async t => {
  const root = resolve(process.env.CUP_GAME_FIXTURE);
  const load = createRequire(root + '/package.json');
  load('ts-node').register({ project: root + '/tsconfig.json', transpileOnly: true });
  const tenantId = process.env.VIVA_TENANT_ID = 'fixture';
  const rulesToken = process.env.GAME_RESTRICTIONS_INTEGRATION_TOKEN = randomBytes(32).toString('hex');
  const evaluationToken = process.env.GAME_ELIGIBILITY_INTEGRATION_TOKEN = randomBytes(32).toString('hex');
  const { GameRestrictionsService } = load('./src/game-restrictions/game-restrictions.service');
  const { GameRestrictionsInternalController } = load('./src/game-restrictions/game-restrictions-internal.controller');
  const { GameEligibilityController } = load('./src/training-restrictions/game-eligibility.controller');
  const { EvaluateGameEligibilityDto } = load('./src/training-restrictions/dto/evaluate-game-eligibility.dto');
  const { ValidationPipe, ConflictException } = load('@nestjs/common');
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const expected = { tenantId, revision: 9, corridor: { lowerOffset: 0.25, upperOffset: 0.5 } };
  let settings = { ...expected, mode: 'ENFORCE' }, reads = 0, value = 2;
  const service = new GameRestrictionsService({ connect: async () => {}, getSettings: async () => settings });
  const rules = new GameRestrictionsInternalController(service);
  const evaluator = new GameEligibilityController({
    async resolveCanonicalLevelByIdentity({ clientId }) {
      assert.equal(clientId, 'actor');
      reads++;
      if (value === 'conflict') throw new ConflictException();
      return value == null ? null : { ratingNumeric: value };
    },
  }, service);
  const transport = async (url, init) => {
    assert.equal(init.redirect, 'error');
    const get = init.method === 'GET';
    assert.equal(url, 'http://127.0.0.1:3000/api/internal/' + (get ? 'game-restrictions/rules' : 'game-eligibility/evaluate'));
    const r = get ? await rules.rules(init.headers['x-cup-game-restrictions-token'])
      : await evaluator.evaluate(init.headers['x-cup-game-eligibility-token'],
        await pipe.transform(JSON.parse(init.body), { type: 'body', metatype: EvaluateGameEligibilityDto }));
    return { status: 200, url, headers: new Headers({ 'Content-Type': 'application/json' }), json: async () => r };
  };
  const args = { expected, evaluationToken, rulesToken, transport };
  const policy = await readGamePolicy(args);
  const range = { schemaVersion: 1, minLevel: 3, maxLevel: 4 };
  const actor = { clientId: 'actor', tenantKey: tenantId, phone: 'synthetic' };
  const game = { id: 'fixture-game', tenantKey: tenantId, status: 'PAID', revision: 17, settings: { levelRestriction: range } };
  const original = { actor, game, verified: true, writerVerified: true };
  const decide = gameAdmission({ evaluationToken, policy, transport, readOriginal: async () => original });
  const request = { gameId: game.id, action: 'JOIN_GAME' };
  await t.test('distinct credentials, bad policy revision and tenant fail closed', async () => {
    await assert.rejects(readGamePolicy({ ...args, rulesToken: evaluationToken }));
    await assert.rejects(readGamePolicy({ ...args, expected: { ...expected, revision: 8 } }));
    game.tenantKey = 'wrong';
    await assert.rejects(decide(request));
    game.tenantKey = tenantId;
  });
  await t.test('CREATE validates range independently of organizer', async () => {
    assert.equal((await decide({ ...request, draft: original, action: 'CREATE_GAME' })).allow, true);
    assert.equal(reads, 0);
    const seat = await decide({ ...request, draft: { ...original, takesSeat: true }, action: 'CREATE_GAME' });
    assert.equal(seat.code, 'OUT_OF_RANGE');
    assert.equal(seat.allow, false);
    assert.equal(reads, 1);
  });
  for (const [level, code] of [[2.74999, 'OUT_OF_RANGE'], [2.75, 'ELIGIBLE'], [4.5, 'ELIGIBLE'],
    [4.50001, 'OUT_OF_RANGE'], [null, 'LEVEL_UNKNOWN'], ['conflict', 'LEVEL_IDENTITY_CONFLICT']]) {
    await t.test('canonical rating ' + level, async () => {
      value = level;
      const r = await decide({ ...request, minLevel: 1, maxLevel: 7, level: 3 });
      assert.equal(r.code, code);
      assert.equal(r.allow, code === 'ELIGIBLE');
    });
  }
  await t.test('unrestricted, unreadable and range clamping', async () => {
    const before = reads;
    game.settings.levelRestriction = null;
    assert.equal((await decide(request)).code, 'UNRESTRICTED');
    assert.equal(reads, before);
    game.settings.levelRestriction = {};
    assert.equal((await decide(request)).allow, false);
    game.settings.levelRestriction = { ...range, minLevel: 1, maxLevel: 7 };
    value = 7;
    assert.equal((await decide(request)).allow, true);
    game.settings.levelRestriction = range;
  });
  await t.test('ordinary and private links, new queue entry, actor-bound invitation and accepted promotion', async () => {
    value = 6;
    for (const isPrivate of [true, false]) {
      game.settings.isPrivate = isPrivate;
      assert.equal((await decide({ ...request, admissionContext: { verified: true } })).allow, false);
    }
    assert.equal((await decide({ ...request, action: 'JOIN_WAITLIST' })).allow, false);
    const before = reads;
    const grant = original.grant = { kind: 'PERSONAL_INVITE', gameId: game.id, reference: 'i1', active: true, ...actor };
    assert.equal((await decide({ ...request, invitationId: 'i1' })).allow, true);
    await assert.rejects(decide({ ...request, invitationId: 'i2' }));
    grant.kind = 'ACCEPTED_WAITLIST_PROMOTION';
    const promote = { ...request, action: 'PROMOTE_GAME_WAITLIST', queueId: 'i1' };
    await assert.rejects(decide(promote));
    grant.accepted = true;
    assert.equal((await decide(promote)).allow, true);
    assert.equal(reads, before);
  });
  await t.test('a confirmed decision is immutable, only a new request sees the new level', async () => {
    value = 3;
    const first = await decide(request);
    value = 6;
    assert.equal((await decide(request)).allow, false);
    assert.equal(first.allow, true);
    assert.equal(Object.isFrozen(first), true);
    settings = { ...settings, revision: 10 };
    await assert.rejects(decide(request));
    settings = null;
    await assert.rejects(decide(request));
  });
});
