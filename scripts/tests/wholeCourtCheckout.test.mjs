import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import * as url from 'node:url';
import {
  composeWholeCourtCheckout,
  wholeCourtCheckoutSource,
} from '../patch_nodered_whole_court_checkout.mjs';
import { gameCreateServiceTable } from '../lib/gameCreatePreparationSource.mjs';

const verify = new Function(
  'msg',
  'env',
  'global',
  'nodeCrypto',
  'nodeUrl',
  wholeCourtCheckoutSource('verify'),
);
const router = new Function(
  'msg',
  'env',
  'global',
  'nodeCrypto',
  'nodeUrl',
  wholeCourtCheckoutSource('router'),
);
const levelVerify = new Function('msg', 'env', 'global', 'nodeCrypto', 'nodeUrl',
  wholeCourtCheckoutSource('verify', { level: true }));
const levelRouter = new Function('msg', 'env', 'global', 'nodeCrypto', 'nodeUrl', 'node',
  wholeCourtCheckoutSource('router', { level: true }));
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const actorToken = 'synthetic-user-bearer';
const now = Date.now();
const tenantId = '11111111-1111-4111-8111-111111111111';
const actorId = '22222222-2222-4222-8222-222222222222';
const draftId = '33333333-3333-4333-8333-333333333333';
const providerClientId = 'synthetic-client';
const prefix = '/lk/integrations/v1/whole-court-checkout';
const stamp = (ms) => new Date(now + ms).toISOString();
const hash = (value) => 'sha256:' + crypto.createHash('sha256').update(value).digest('hex');
const target = {
  actorId,
  providerClientId,
  tenantId,
  stationId: Object.keys(gameCreateServiceTable)[0],
  roomId: 'synthetic-room',
  startsAt: '2035-04-02T10:00:00.000Z',
  endsAt: '2035-04-02T11:00:00.000Z',
  amountMinor: 320000,
};
const checkoutUrl = 'https://pay.vivacrm.ru/synthetic-checkout';
const payment = {
  transactionId: 'synthetic-transaction',
  bookingIds: ['synthetic-booking'],
  exerciseId: 'synthetic-exercise',
  paymentUrl: checkoutUrl,
};
const idFor = (digest) => {
  const bytes = Buffer.from(
    hash(
      'booked-operation-admission:v1\0lk2-api\0' + tenantId + '\0' + actorId + '\0' + digest,
    ).slice(7, 39),
    'hex',
  );
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
};

function request(
  mode,
  { key = 'synthetic-key', changeBody = {}, changeClaims = {}, changeHeaders = {} } = {},
) {
  const path = prefix + '/' + mode;
  const digest = hash(key);
  const body = {
    contractVersion: 1,
    action: 'CREATE_GAME',
    operationId: idFor(digest),
    draftId,
    stationId: target.stationId,
    roomId: target.roomId,
    startsAt: target.startsAt,
    endsAt: target.endsAt,
    amountMinor: target.amountMinor,
    currency: 'RUB',
    ...changeBody,
  };
  const sec = Math.floor(now / 1000);
  const claims = {
    iss: 'lk2-test',
    aud: 'lk1-owner-test',
    sub: actorId,
    iat: sec,
    nbf: sec,
    exp: sec + 60,
    jti: '44444444-4444-4444-8444-444444444444',
    sid: '55555555-5555-4555-8555-555555555555',
    contract_version: 1,
    caller: 'lk2-api',
    scope: 'game-create.whole-court.' + mode,
    method: 'POST',
    path,
    tenant_id: tenantId,
    tenant_key: 'iSkq6G',
    provider: 'VIVA',
    provider_client_id: providerClientId,
    operation_id: body.operationId,
    request_sha256: hash('whole-court:' + mode + ':v1\0' + JSON.stringify(body)),
    correlation_id: 'synthetic-correlation',
    idempotency_key_sha256: digest,
    actor_token_sha256: hash(actorToken),
    actor_token_expires_at: stamp(120000),
    ...changeClaims,
  };
  const pack = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input =
    pack({ alg: 'RS256', typ: 'phub-subscription-runtime-actor-delegation+jwt', kid: 'test-key' }) +
    '.' +
    pack(claims);
  const jwt =
    input + '.' + crypto.sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
  const headers = {
    'content-type': 'application/json',
    'x-subscription-actor-delegation': jwt,
    'x-subscription-actor-token': actorToken,
    'x-correlation-id': 'synthetic-correlation',
    ...changeHeaders,
  };
  return { req: { originalUrl: path, method: 'POST', headers, body }, payload: body };
}

class Harness {
  calls = [];
  rows = new Map();
  status = 'WAITING';
  payStatusCode = 200;
  dropAck;
  impossibleClaimAck = false;
  changePayment = {};
  changeTransaction = {};
  price = target.amountMinor;
  profileId = providerClientId;
  profile = {};
  levelResult = {};
  levelStatusCode = 200;
  levelWarnings = [];

  constructor(extra = {}, level = false) {
    this.verify = level ? levelVerify : verify;
    this.router = level ? levelRouter : router;
    this.env = {
      get: (name) =>
        ({
          LK1_WHOLE_COURT_CHECKOUT_ENABLED: 'true',
          LK1_WHOLE_COURT_CHECKOUT_TARGET: JSON.stringify(target),
          LK1_BOOKED_OPERATION_RECEIVER_ENABLED: 'true',
          BOOKED_OPERATION_EXECUTION_ENABLED: 'true',
          LK2_BOOKED_OPERATION_DELEGATION_ISSUER: 'lk2-test',
          LK2_BOOKED_OPERATION_DELEGATION_AUDIENCE: 'lk1-owner-test',
          LK2_BOOKED_OPERATION_DELEGATION_KEY_ID: 'test-key',
          LK2_BOOKED_OPERATION_DELEGATION_PUBLIC_KEY_PEM: publicKey.export({
            type: 'spki',
            format: 'pem',
          }),
          ...extra,
        })[name],
    };
    this.global = {
      get: (name) =>
        ({
          vivacrm_access_token: 'synthetic-admin-bearer',
          vivacrm_token_expires_at: now + 300000,
        })[name],
    };
  }

  start(mode, options) {
    const [accepted, denied] = this.verify(request(mode, options), this.env, this.global, crypto, url);
    return denied ? [null, null, null, denied] : this.route(accepted);
  }

  route(msg) {
    return this.router(msg, this.env, this.global, crypto, url, { warn: value => this.levelWarnings.push(value) });
  }

  advance(output) {
    const [find, write, http] = output;
    if (find) {
      const row = this.rows.get(find.payload._id);
      return this.route({ ...find, payload: row ? [structuredClone(row)] : [] });
    }
    if (write) {
      const [filter, update, options] = write.payload;
      assert.equal(options.writeConcern.w, 'majority');
      let row = this.rows.get(filter._id);
      let result = { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      if (!row && options.upsert) {
        row = { _id: filter._id, ...structuredClone(update.$setOnInsert) };
        this.rows.set(row._id, row);
        result = { ...result, upsertedCount: 1, upsertedId: row._id };
      } else if (row && Object.entries(filter).every(([key, value]) => row[key] === value)) {
        Object.assign(row, update.$set);
        for (const key of Object.keys(update.$unset || {})) delete row[key];
        result.matchedCount = 1;
      }
      return this.route({
        ...write,
        payload:
          this.impossibleClaimAck && write._wholeCourt.phase === 'claimed'
            ? { ...result, matchedCount: 1 }
            : result,
        ...(this.dropAck === write._wholeCourt.phase
          ? { error: { message: 'synthetic ack lost' } }
          : {}),
      });
    }
    assert.ok(http);
    assert.equal(http.followRedirects, false);
    assert.equal(http.maxRedirects, 0);
    assert.equal(http.headers['X-Correlation-ID'], 'synthetic-correlation');
    this.calls.push({ method: http.method, url: http.url, payload: http.payload });
    let payload;
    if (http.url.endsWith('/profile')) payload = { id: this.profileId, ...this.profile };
    else if (http.url.endsWith('/api/internal/game-eligibility/evaluate')) {
      assert.equal(http.headers.Authorization, undefined);
      const { action, activityId, requestId, tenantId, minLevel, maxLevel } = http.payload;
      payload = { schemaVersion: 1, action, activityId, requestId, tenantId,
        decision: 'ALLOW', code: minLevel === null ? 'UNRESTRICTED' : 'ELIGIBLE',
        rule: minLevel === null ? null : { minLevel, maxLevel }, enforced: true, shadow: false,
        retryable: false, evaluatedAt: new Date().toISOString(), ...this.levelResult };
    }
    else if (http.url.includes('/price?')) payload = { total: this.price, currency: 'RUB' };
    else if (http.url.endsWith('/pay')) payload = { ...payment, ...this.changePayment };
    else if (http.url.endsWith('/transactions/' + payment.transactionId + '/status'))
      payload = { transactionStatus: this.status };
    else if (http.url.endsWith('/transactions/' + payment.transactionId)) {
      payload = {
        id: payment.transactionId,
        status: this.status,
        currency: 'RUB',
        toPay: target.amountMinor,
        client: { id: providerClientId },
        exercise: { id: payment.exerciseId },
        products: [{ bookingIds: payment.bookingIds }],
        paymentDueDate: stamp(180000),
        ...this.changeTransaction,
      };
    } else assert.fail('unexpected HTTP target: ' + http.url);
    return this.route({
      ...http,
      statusCode: http.url.endsWith('/internal/game-eligibility/evaluate') ? this.levelStatusCode
        : http.method === 'POST' ? this.payStatusCode : 200,
      ...(http.url.endsWith('/internal/game-eligibility/evaluate') && this.levelStatusCode === null
        ? { error: { message: 'synthetic HTTP timeout' } } : {}),
      responseUrl: http.url,
      payload,
    });
  }

  finish(output) {
    for (let i = 0; i < 20; i++) {
      if (output[3]) return output[3];
      output = this.advance(output);
    }
    assert.fail('unbounded checkout flow');
  }

  run(mode, options) {
    return this.finish(this.start(mode, options));
  }
  posts() {
    return this.calls.filter((call) => call.method === 'POST' && call.url.endsWith('/pay'));
  }
}

const levelConfig = { LK_GAME_LEVEL_MODE: 'enforce', LK_GAME_LEVEL_CUP_ORIGIN: 'http://127.0.0.1:21003',
  LK_GAME_LEVEL_CUP_TOKEN: 'synthetic-game-level-token' };
const levelRule = { schemaVersion: 1, minLevel: 3.125, maxLevel: 4.7 };
const syntheticPhone = ['999', '000', '00', '01'];
const managed = (levelRestriction = levelRule) => ({ changeBody: { levelRestriction } });
const evaluations = (harness) => harness.calls.filter(call => call.url.endsWith('/internal/game-eligibility/evaluate'));

test('LEVEL whole-court denies missing, malformed, mismatched and unavailable admission with zero writes', () => {
  for (const [options, result, config, status] of [
    [undefined, {}, levelConfig, 409],
    [managed({ ...levelRule, maxLevel: 9 }), {}, levelConfig, 403],
    [managed(), { decision: 'DENY', code: 'OUT_OF_RANGE' }, levelConfig, 409],
    [managed(), { requestId: 'other-operation' }, levelConfig, 503],
    [managed(), { tenantId: 'other-tenant' }, levelConfig, 503],
    [managed(), { enforced: false, shadow: true }, levelConfig, 503],
    [managed(), { evaluatedAt: new Date(Date.now() - 30000).toISOString() }, levelConfig, 503],
    [managed(), {}, { LK_GAME_LEVEL_MODE: 'enforce' }, 503],
    [managed(), {}, { ...levelConfig, LK_GAME_LEVEL_MODE: 'invalid' }, 503],
  ]) {
    const h = new Harness(config, true);
    h.levelResult = result;
    assert.equal(h.run('reserve', options).statusCode, status);
    assert.equal(h.rows.size, 0);
    assert.equal(h.posts().length, 0);
  }
  const h = new Harness(levelConfig, true);
  h.profile = { phone: '+7' + syntheticPhone.join(''), phoneNumber: '7' + syntheticPhone.slice(0, -1).join('') + '02' };
  assert.equal(h.run('reserve', managed()).statusCode, 503);
  assert.equal(evaluations(h).length, 0);
  assert.equal(h.rows.size, 0);
  assert.equal(h.posts().length, 0);
});

test('LEVEL whole-court OFF keeps the signed writer and uses no CUP with or without configuration', () => {
  for (const [config, options] of [[{}, managed()], [{ ...levelConfig, LK_GAME_LEVEL_MODE: 'off' }, managed()],
    [{ LK_GAME_LEVEL_MODE: 'off' }, undefined]]) {
    const h = new Harness({ ...config, LK_TRAINING_LEVEL_MODE: 'enforce' }, true);
    h.levelResult = { enforced: false, code: 'GUARD_DISABLED' };
    assert.equal(h.run('reserve', options).payload.status, 'AWAITING_PAYMENT');
    assert.equal(evaluations(h).length, 0);
    assert.equal(h.posts().length, 1);
  }
  const h = new Harness({ LK_GAME_LEVEL_MODE: 'off' }, true);
  h.profileId = 'foreign-actor';
  assert.equal(h.run('reserve', managed()).statusCode, 403);
  assert.equal(h.rows.size, 0);
  assert.equal(h.posts().length, 0);
});

test('LEVEL whole-court SHADOW observes denies and CUP outages without vetoing the signed writer', () => {
  for (const [config, response, status, expectedReads, warning] of [
    [{ LK_GAME_LEVEL_MODE: 'shadow' }, {}, 200, 0, 'PARTICIPATION_LEVEL_UNAVAILABLE'],
    [{ ...levelConfig, LK_GAME_LEVEL_MODE: 'shadow' },
      { decision: 'DENY', code: 'OUT_OF_RANGE', enforced: false, shadow: true }, 200, 1, 'OUT_OF_RANGE'],
    [{ ...levelConfig, LK_GAME_LEVEL_MODE: 'shadow' }, {}, 503, 1, 'PARTICIPATION_LEVEL_UNAVAILABLE'],
    [{ ...levelConfig, LK_GAME_LEVEL_MODE: 'shadow' }, {}, null, 1, 'PARTICIPATION_LEVEL_UNAVAILABLE'],
  ]) {
    const h = new Harness({ ...config, LK_TRAINING_LEVEL_MODE: 'off' }, true);
    h.levelResult = response;
    h.levelStatusCode = status;
    assert.equal(h.run('reserve', managed()).payload.status, 'AWAITING_PAYMENT');
    assert.equal(evaluations(h).length, expectedReads);
    assert.equal(h.posts().length, 1);
    assert.deepEqual(h.levelWarnings, [{ code: warning, mode: 'shadow' }]);
  }
});

test('LEVEL whole-court uses exact signed rule and verified actor before dispatch and preserves paid replay', () => {
  for (const rule of [levelRule, null]) {
    const h = new Harness(levelConfig, true);
    h.profile = { phone: `+7 (${syntheticPhone[0]}) ${syntheticPhone.slice(1).join('-')}`, phoneNumber: '8' + syntheticPhone.join('') };
    assert.equal(h.run('reserve', managed(rule)).payload.status, 'AWAITING_PAYMENT');
    assert.equal(h.posts().length, 1);
    assert.equal(evaluations(h).length, 1);
    assert.deepEqual(evaluations(h)[0].payload, {
      requestId: idFor(hash('synthetic-key')), activityId: draftId, action: 'CREATE_GAME',
      tenantId: 'iSkq6G', clientId: providerClientId, phone: '7' + syntheticPhone.join(''),
      minLevel: rule?.minLevel ?? null, maxLevel: rule?.maxLevel ?? null,
    });
    h.levelResult = { decision: 'DENY', code: 'OUT_OF_RANGE' };
    h.status = 'PAID';
    const confirmation = h.run('confirm', managed(rule));
    assert.equal(confirmation.payload.receipt.transactionId, payment.transactionId);
    assert.deepEqual(h.run('reserve', managed(rule)).payload, confirmation.payload);
    assert.equal(h.run('reserve', managed({ ...levelRule, maxLevel: 6 })).statusCode, 409);
    assert.equal(evaluations(h).length, 1);
    assert.equal(h.posts().length, 1);
  }
});

test('LEVEL whole-court checks an admission-only retry and reads historical paid attempts without CUP', () => {
  const h = new Harness(levelConfig, true);
  h.price++;
  assert.equal(h.run('reserve', managed()).payload.code, 'WHOLE_COURT_PRICE_CHANGED');
  assert.equal(h.rows.size, 1);
  h.price--;
  h.levelResult = { decision: 'DENY', code: 'LEVEL_UNKNOWN' };
  assert.equal(h.run('reserve', managed()).payload.code, 'LEVEL_UNKNOWN');
  assert.equal(h.rows.size, 1);
  assert.equal(h.posts().length, 0);
  assert.equal(evaluations(h).length, 2);

  const old = new Harness();
  assert.equal(old.run('reserve').payload.status, 'AWAITING_PAYMENT');
  const updated = new Harness({}, true);
  updated.rows = old.rows;
  updated.status = 'PAID';
  assert.equal(updated.run('confirm').payload.receipt.transactionId, payment.transactionId);
  assert.equal(evaluations(updated).length, 0);
  assert.equal(updated.posts().length, 0);
});

test('LEVEL whole-court stops an expired approval at the slot ACK and never resubmits that slot', () => {
  const h = new Harness(levelConfig, true);
  let output = h.start('reserve', managed());
  while (output[1]?._wholeCourt.phase !== 'claimed') output = h.advance(output);
  output[1]._wholeCourt.levelProofAt = Date.now() - 15000;
  assert.equal(h.finish(output).payload.status, 'UNKNOWN');
  assert.equal(h.run('reserve', managed()).payload.status, 'UNKNOWN');
  assert.equal(h.posts().length, 0);
});

test('LEVEL whole-court fences a mode change at claim ACK and preserves an already dispatched checkout', () => {
  const config = { ...levelConfig, LK_GAME_LEVEL_MODE: 'off' };
  const interrupted = new Harness(config, true);
  let output = interrupted.start('reserve', managed());
  while (output[1]?._wholeCourt.phase !== 'claimed') output = interrupted.advance(output);
  config.LK_GAME_LEVEL_MODE = 'enforce';
  assert.equal(interrupted.finish(output).payload.status, 'UNKNOWN');
  assert.equal(interrupted.run('reserve', managed()).payload.status, 'UNKNOWN');
  assert.equal(interrupted.posts().length, 0);

  for (const [before, after] of [['shadow', 'off'], ['off', 'shadow'], ['enforce', 'off']]) {
    config.LK_GAME_LEVEL_MODE = before;
    const nonEnforcing = new Harness(config, true);
    if (before === 'shadow') nonEnforcing.levelResult = { enforced: false, shadow: true };
    let authorized = nonEnforcing.start('reserve', managed());
    while (authorized[1]?._wholeCourt.phase !== 'claimed') authorized = nonEnforcing.advance(authorized);
    config.LK_GAME_LEVEL_MODE = after;
    assert.equal(nonEnforcing.finish(authorized).payload.status, 'AWAITING_PAYMENT');
    assert.equal(nonEnforcing.posts().length, 1);
  }

  config.LK_GAME_LEVEL_MODE = 'off';
  const dispatched = new Harness(config, true);
  assert.equal(dispatched.run('reserve', managed()).payload.status, 'AWAITING_PAYMENT');
  config.LK_GAME_LEVEL_MODE = 'enforce';
  dispatched.levelResult = { decision: 'DENY', code: 'OUT_OF_RANGE' };
  dispatched.status = 'PAID';
  const confirmed = dispatched.run('confirm', managed());
  assert.equal(confirmed.payload.receipt.transactionId, payment.transactionId);
  assert.deepEqual(dispatched.run('reserve', managed()).payload, confirmed.payload);
  assert.equal(dispatched.posts().length, 1);
  assert.equal(evaluations(dispatched).length, 0);
});

test('concurrent reserve, same checkout, exact paid receipt, no second Viva POST', () => {
  const h = new Harness();
  // Let both requests read that the row is absent and fetch the price before either wins the claim.
  const beforeClaim = (output) => {
    while (output[1]?._wholeCourt.phase !== 'claimed') output = h.advance(output);
    return output;
  };
  const first = beforeClaim(h.start('reserve'));
  const second = beforeClaim(h.start('reserve'));
  const result = h.finish(first);
  assert.equal(result.payload.status, 'AWAITING_PAYMENT');
  assert.equal(result.payload.paymentUrl, checkoutUrl);
  assert.deepEqual(h.finish(second).payload, result.payload);
  assert.equal(h.posts().length, 1);
  assert.equal(result.headers['X-Correlation-ID'], 'synthetic-correlation');
  const pay = h.posts()[0].payload;
  assert.match(pay.baseRedirectUrl, /\/games\/new\?paymentReturn=/);
  assert.equal(pay.successUrl, pay.baseRedirectUrl);
  assert.equal(pay.failUrl, pay.baseRedirectUrl);
  assert.equal(pay.timeFrom, '2035-04-02T13:00:00+03:00');
  assert.equal(h.run('confirm').payload.status, 'UNKNOWN');
  h.status = 'PAID';
  const confirmed = h.run('confirm');
  assert.equal(confirmed.payload.status, 'CONFIRMED');
  assert.deepEqual(confirmed.payload.receipt, {
    provider: 'VIVA',
    amountMinor: target.amountMinor,
    currency: 'RUB',
    transactionId: payment.transactionId,
    exerciseId: payment.exerciseId,
    bookingId: payment.bookingIds[0],
    confirmedAt: confirmed.payload.receipt.confirmedAt,
  });
  assert.deepEqual(h.run('reserve').payload, confirmed.payload);
  assert.deepEqual(h.run('confirm').payload, confirmed.payload);
  assert.equal(h.rows.size, 3);
  assert.equal(h.run('reserve', { key: 'another-key' }).statusCode, 409);
  assert.equal(h.posts().length, 1);
  assert.equal(JSON.stringify([...h.rows.values()]).includes(checkoutUrl), false);
  assert.equal(JSON.stringify(confirmed).includes(actorToken), false);
  assert.equal(JSON.stringify(confirmed).includes('synthetic-admin-bearer'), false);
});

test('read never creates, price drift forbids a write, and lost claim ACK never dispatches', () => {
  const h = new Harness();
  assert.equal(h.run('confirm').statusCode, 404);
  h.price++;
  assert.equal(h.run('reserve').payload.code, 'WHOLE_COURT_PRICE_CHANGED');
  assert.deepEqual(
    [...h.rows.values()].map((row) => row.kind),
    ['WHOLE_COURT_CHECKOUT_V1_ADMISSION'],
  );
  h.price--;
  h.dropAck = 'claimed';
  assert.equal(h.run('reserve').payload.status, 'UNKNOWN');
  h.dropAck = undefined;
  assert.equal(h.run('reserve').payload.status, 'UNKNOWN');
  assert.equal(h.run('confirm').payload.status, 'UNKNOWN');
  assert.equal(h.posts().length, 0);
  const impossible = new Harness();
  impossible.impossibleClaimAck = true;
  assert.equal(impossible.run('reserve').payload.status, 'UNKNOWN');
  assert.equal(impossible.posts().length, 0);
});

test('ambiguity, bad links and multiple booking IDs never lead to a replacement payment', () => {
  for (const invalid of [
    { transactionId: undefined },
    { exerciseId: undefined },
    { paymentUrl: 'https://pay.vivacrm.ru@127.0.0.1/payment' },
    { paymentUrl: 'https://pay.vivacrm.ru.foreign.invalid/payment' },
    { bookingIds: ['synthetic-booking', 'extra-booking'] },
  ]) {
    const h = new Harness();
    h.changePayment = invalid;
    assert.equal(h.run('reserve').payload.status, 'UNKNOWN');
    h.changePayment = {};
    assert.equal(h.run('reserve').payload.status, 'UNKNOWN');
    assert.equal(h.run('confirm').payload.status, 'UNKNOWN');
    assert.equal(h.posts().length, 1);
  }
});

test('provider amount, owner, booking, exercise and transaction must match the stored response', () => {
  const h = new Harness();
  h.run('reserve');
  h.status = 'PAID';
  for (const mismatch of [
    { toPay: target.amountMinor + 1 },
    { currency: 'USD' },
    { client: { id: 'another-client' } },
    { exercise: { id: 'another-exercise' } },
    { products: [{ bookingIds: ['another-booking'] }] },
    { id: 'another-transaction' },
    { refundedAmountMinor: 100 },
    { cardPaymentInfo: { status: 'PARTIAL_REFUND' } },
    { refundSum: 1 },
    { refundedAt: stamp(-5000) },
    { transactionRefunds: [{}] },
    { cardPaymentStatus: { status: 'REFUNDED' } },
    { paymentStatus: 'REFUND' },
  ]) {
    h.changeTransaction = mismatch;
    assert.equal(h.run('confirm').payload.status, 'UNKNOWN');
    assert.equal(h.rows.size, 2);
  }
  h.changeTransaction = {};
  assert.equal(h.run('confirm').payload.status, 'CONFIRMED');
  assert.equal(h.posts().length, 1);
});

test('known admin response can omit aliases, but the provider must confirm the original transaction', () => {
  const h = new Harness();
  h.status = 'UNPAID';
  h.changeTransaction = {
    client: undefined,
    exercise: undefined,
    products: undefined,
    currency: undefined,
    status: undefined,
    cardPaymentInfo: { status: 'NEW' },
    paymentDueDate: '2035-04-02T12:00:55.123456789+03:00',
  };
  const checkout = h.run('reserve');
  assert.equal(checkout.payload.expiresAt, '2035-04-02T09:00:55.123Z');
  assert.equal(checkout.payload.paymentUrl, checkoutUrl);
  h.changeTransaction.toPay = 0;
  assert.equal(h.run('reserve').payload.status, 'UNKNOWN');
  h.status = 'REFUND';
  assert.equal(h.run('confirm').payload.status, 'UNKNOWN');
  h.status = 'PAID';
  assert.equal(h.run('confirm').payload.status, 'CONFIRMED');
  const confirmed = [...h.rows.values()].find((row) => row.phase === 'CONFIRMED');
  assert.equal(confirmed.confirmation.providerStatus, 'PAID');
  assert.match(confirmed.evidenceSha256, /^sha256:[a-f0-9]{64}$/);
  confirmed.confirmation.providerStatus = 'REFUND';
  assert.equal(h.run('confirm').payload.status, 'UNKNOWN');
  assert.equal(h.posts().length, 1);
});

test('async carrier IDs are saved for investigation and never treated as a transaction', () => {
  const h = new Harness();
  h.payStatusCode = 202;
  h.changePayment = {
    id: 'opaque-operation-id',
    transactionId: undefined,
    exerciseId: undefined,
    paymentUrl: undefined,
    bookingIds: undefined,
  };
  assert.equal(h.run('reserve').payload.status, 'UNKNOWN');
  const row = [...h.rows.values()].find((record) => record.phase === 'UNRESOLVED');
  assert.equal(row.providerCorrelationId, 'opaque-operation-id');
  assert.equal(row.transactionId, undefined);
  assert.equal(h.run('reserve').payload.status, 'UNKNOWN');
  assert.equal(h.run('confirm').payload.status, 'UNKNOWN');
  assert.equal(h.posts().length, 1);
  assert.ok(!h.calls.some((call) => call.url.includes('/transactions/')));
});

test('original Viva acknowledgement is retained if delegation expires after dispatch', () => {
  const h = new Harness();
  let output = h.start('reserve');
  while (output[2]?.method !== 'POST') output = h.advance(output);
  const dispatch = output[2];
  dispatch._wholeCourt.claims.exp = 1;
  const response = h.finish(h.advance(output));
  assert.equal(response.statusCode, 503);
  assert.equal(
    [...h.rows.values()].find((row) => row.phase === 'HELD').transactionId,
    payment.transactionId,
  );
  assert.equal(h.run('reserve').payload.status, 'AWAITING_PAYMENT');
  assert.equal(h.posts().length, 1);
});

test('expired checkout offers no link and lost receipt acknowledgement is read back', () => {
  const h = new Harness();
  for (const paymentDueDate of [stamp(-1000), '2035-02-30T12:00:00+03:00']) {
    h.changeTransaction = { paymentDueDate };
    assert.equal(h.run('reserve').payload.status, 'UNKNOWN');
  }
  h.status = 'PAID';
  h.dropAck = 'receiptClaimed';
  const result = h.run('confirm');
  assert.equal(result.payload.status, 'CONFIRMED');
  assert.deepEqual(h.run('confirm').payload, result.payload);
  assert.equal(h.posts().length, 1);
});

test('disabled, forged, foreign and out-of-policy requests fail before storage or Viva', () => {
  const disabled = new Harness({ LK1_WHOLE_COURT_CHECKOUT_ENABLED: 'false' });
  assert.equal(disabled.run('reserve').statusCode, 503);
  assert.equal(disabled.calls.length, 0);
  for (const params of [
    { changeClaims: { scope: 'wrong' } },
    { changeClaims: { tenant_key: 'foreign' } },
    { changeBody: { amountMinor: target.amountMinor + 1 } },
    { changeBody: { transactionId: payment.transactionId } },
    { changeHeaders: { 'x-subscription-actor-token': 'synthetic-foreign-bearer' } },
  ]) {
    const h = new Harness();
    assert.ok(h.run('reserve', params).statusCode >= 400);
    assert.equal(h.calls.length, 0);
    assert.equal(h.rows.size, 0);
  }
  const foreign = new Harness();
  foreign.profileId = 'synthetic-foreign-client';
  assert.equal(foreign.run('reserve').payload.code, 'WHOLE_COURT_ACTOR_MISMATCH');
  assert.equal(foreign.posts().length, 0);
});

test('composer uses the approved Mongo anchor and adds only private graph nodes', () => {
  const source = [
    { id: 'lk1tab', type: 'tab' },
    { id: 'lk1mongo', type: 'mongodb4-client' },
    {
      id: 'lk_subscription_booking_find_20260804',
      z: 'lk1tab',
      type: 'mongodb4',
      collection: 'lk_subscription_daily_booking_ops',
      operation: 'find',
      clientNode: 'lk1mongo',
    },
  ];
  const bytes = Buffer.from(JSON.stringify(source));
  const { candidate } = composeWholeCourtCheckout(bytes, 'whole-court-fixture');
  assert.deepEqual(candidate.slice(0, source.length), source);
  assert.deepEqual(
    candidate.filter((n) => n.type === 'http in').map((n) => n.url),
    [prefix + '/reserve', prefix + '/confirm'],
  );
  assert.equal(candidate.filter((n) => n.collection === 'lk_whole_court_checkout_ops').length, 2);
  assert.throws(() =>
    composeWholeCourtCheckout(Buffer.from(JSON.stringify(candidate)), 'whole-court-fixture'),
  );
  assert.throws(() => composeWholeCourtCheckout(Buffer.from('[]'), 'whole-court-fixture'));
  const levelGraph = composeWholeCourtCheckout(bytes, 'level-whole-court-fixture', { level: true }).candidate;
  const topology = graph => graph.map(node => {
    const copy = { ...node };
    delete copy.func;
    return copy;
  });
  assert.deepEqual(topology(levelGraph), topology(candidate));
  assert.equal(levelGraph.filter((node, index) => node.func !== candidate[index].func).length, 2);
});

const ciMongoUri = process.env.COMMUNITY_MONTHLY_TEST_MONGO_URI;
if (ciMongoUri && (process.env.GITHUB_ACTIONS !== 'true' || ciMongoUri !== 'mongodb://127.0.0.1:27017'))
  throw new Error('Whole-court checkout tests require the isolated CI loopback Mongo service');
const localMongoUri = process.env.LEVEL_WHOLE_COURT_TEST_MONGO_URI;
if (localMongoUri && !/^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(localMongoUri))
  throw new Error('LEVEL whole-court tests require an explicitly provisioned disposable loopback Mongo service');
const mongoUri = localMongoUri || ciMongoUri;

test('real Mongo allows only one concurrent LEVEL provider dispatch', { skip: !mongoUri }, async (t) => {
  const { MongoClient } = await import('mongodb');
  const mongo = new MongoClient(mongoUri, {
    directConnection: true,
    serverSelectionTimeoutMS: 5000,
  });
  const dbName = 'whole_court_checkout_' + crypto.randomUUID().replaceAll('-', '');
  const db = mongo.db(dbName);
  const rows = db.collection('lk_whole_court_checkout_ops');
  t.after(async () => {
    try {
      await db.dropDatabase();
    } finally {
      await mongo.close();
    }
  });
  const h = new Harness(levelConfig, true);
  const commands = ['original', 'new-key'].map((key) => {
    let output = h.start('reserve', { ...managed(), key });
    while (output[1]?._wholeCourt.phase !== 'claimed') output = h.advance(output);
    return output[1];
  });
  const results = await Promise.allSettled(
    commands.map((message) => rows.updateOne(...message.payload)),
  );
  for (const result of results)
    if (result.status === 'rejected') assert.equal(result.reason.code, 11000);
  const outputs = results.map((result, index) =>
    h.route({
      ...commands[index],
      payload: result.value,
      ...(result.status === 'rejected' ? { error: { code: 11000 } } : {}),
    }),
  );
  assert.equal(outputs.filter((entry) => entry[2]?.method === 'POST').length, 1);
  assert.equal(evaluations(h).length, 2);
  assert.equal(await rows.countDocuments({}), 1);
});
