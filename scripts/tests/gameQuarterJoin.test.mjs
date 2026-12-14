import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { composePaidJoinRouter } from '../patch_live_paid_join_recovery.mjs';

const read = name => readFileSync('scripts/nodered_games_nodes/fn_' + name + '.js', 'utf8');
const env = { get: key => key === 'LK_GAME_RATINGS_ORIGIN' ? 'https://padlhub.su/seliger' : undefined };
const store = new Map([['vivacrm_access_token', 'fixture'], ['vivacrm_token_expires_at', Date.now() + 300000]]);
const node = code => {
  const run = new Function('msg', 'global', 'env', code);
  return (msg, config = env) => run(msg, store, config);
};
const prepare = node(read('split_join_prepare'));
const router = node(read('split_router'));
const composed = node(composePaidJoinRouter(read('split_router'), 5));
const gateway = node(readFileSync('scripts/nodered_subscription_booking_nodes/fn_subscription_booking_router.js', 'utf8'));
const actor = { id: 'guest', phone: '7'.padEnd(11, '1') };
const range = { minGrade: 'D+', minLevel: 2, maxGrade: 'D+', maxLevel: 3 };
const game = { id: 'game', settings: { minRating: 'D+', maxRating: 'D+', ratingGame: true },
  booking: { date: '2027-01-02', exerciseId: 'exercise', studioId: 'station', roomId: 'court', durationMinutes: 60 },
  metadata: { ratingRangePrecise: range, splitPayment: { enabled: true, shareAmount: 1200, totalAmount: 4800 } } };
const req = { params: { gameId: game.id }, headers: { authorization: 'Bearer fixture' }, query: { operationId: 'operation-fixture' } };
function start(paymentMode, source = game) {
  return prepare({ req, _splitJoinGameId: game.id, payload: [source],
    _splitJoinBody: { clientPhone: actor.phone, clientId: actor.id, paymentMode, clientSubscriptionId: 'pass',
      ratingNumeric: 2.5, quarterChecked: true, ratingRangePrecise: null } });
}
function admission(mode) {
  const prepared = start(mode);
  const msg = prepared[3] ?? prepared[0];
  assert.ok(msg, JSON.stringify(prepared[1]?.payload));
  const ctx = msg._splitCtx;
  assert.deepEqual(ctx.quarterRange, { from: 225000, until: 275000 });
  assert.equal(ctx.quarterChecked, undefined);
  // Pricing is independently covered in splitRouter.transactionAndSubscription.
  Object.assign(ctx, { step: 'token', exactCourtPriceVerified: true, legacyPricingRecovery: null });
  const result = router({ req, _splitCtx: ctx, statusCode: 200, payload: { access_token: 'fixture' } });
  if (mode === 'subscription') return [gateway, result[3]];
  assert.equal(result[0]?._splitCtx.step, 'verify_room_studio');
  return [router, router({ ...result[0], payload: { id: 'court' }, statusCode: 200 })[0]];
}
for (const mode of ['one_time', 'subscription']) {
  test(mode + ' validates the authenticated participant and fresh CUP score before new booking', () => {
    for (const value of [2.24999, 2.25, 2.74999, 2.75, null, '2.5', 'conflict', 'mismatch', 'unavailable']) {
      const [run, profile] = admission(mode);
      assert.equal(profile?.method, 'GET');
      assert.match(profile.url, /\/profile$/);
      const lookup = run({ ...profile, payload: actor, statusCode: 200 })[0];
      assert.equal(lookup?.url, 'https://padlhub.su/seliger/lk/games/ratings/me');
      assert.equal(lookup.followRedirects, false);
      assert.equal(lookup.headers.Authorization, 'Bearer fixture');
      const row = { clientId: value === 'mismatch' ? 'other' : actor.id, source: 'CUP_CANONICAL',
        status: value === 'conflict' ? 'CONFLICT' : value === null ? 'UNRATED' : 'RATED', ratingNumeric: value };
      const out = run({ ...lookup, statusCode: value === 'unavailable' ? 503 : 200, payload: { ok: true, items: [row] } });
      if ([2.25, 2.74999].includes(value)) {
        assert.equal(out[0]?._splitCtx.quarterChecked, true);
        assert.equal(out[0]?.method, mode === 'one_time' ? 'POST' : 'GET');
        assert.ok(out[0].url.endsWith(mode === 'one_time' ? '/bookings' : '/exercises/exercise'));
      } else {
        assert.equal(out[0], null);
        const refusal = out.find(Boolean);
        assert.equal(refusal.statusCode, typeof value === 'number' || value === null ? 403 : 503);
        if (typeof value === 'number') assert.equal(refusal.payload.details.code, 'LEVEL_NOT_ALLOWED');
      }
    }
  });
  test(mode + ' cannot substitute another actor or redirect an access token', () => {
    const [run, profile] = admission(mode);
    const bad = run({ ...structuredClone(profile), payload: { ...actor, id: 'other' }, statusCode: 200 });
    assert.equal(bad.find(Boolean).statusCode, 403);
    const missing = run({ ...profile, payload: actor, statusCode: 200 }, { get: () => 'https://example.invalid' });
    assert.equal(missing[0], null);
    assert.equal(missing.find(Boolean).statusCode, 503);
  });
}
test('paid recovery does not turn a pre-claim level refusal into an ambiguous checkout', () => {
  const ctx = { step: 'quarter_rating', paidJoinScope: 'fixture', action: 'join', clientId: actor.id,
    quarterRange: { from: 225000, until: 275000 } };
  const out = composed({ _splitCtx: ctx, statusCode: 200, payload: { ok: true, items: [
    { clientId: actor.id, source: 'CUP_CANONICAL', status: 'RATED', ratingNumeric: 2.8 }] } });
  assert.equal(out[0], null);
  assert.equal(out[1].payload.details.code, 'LEVEL_NOT_ALLOWED');
  assert.equal(out[5], undefined);
});
test('partial edits retain the stored rule and cannot widen it', () => {
  const patch = node(read('patch'));
  const out = patch({ req, _organizerGuardSnapshot: { privateGame: game }, payload: {
    metadata: { gameTitle: 'updated', ratingRangePrecise: null }, settings: { minRating: 'D', maxRating: 'A' } } });
  const saved = out[0].payload.$set;
  assert.deepEqual(saved.metadata.ratingRangePrecise, range);
  assert.deepEqual(saved.settings, game.settings);
});
test('invalid range cannot fall back to the full grade', () => {
  const bad = start('one_time', { ...game, metadata: { ratingRangePrecise: { ...range, minLevel: 4 } } });
  assert.equal(bad[1]?.payload.details.code, 'GAME_LEVEL_RANGE_INVALID');
});
