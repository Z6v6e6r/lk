import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as crypto from 'node:crypto';
import { URL } from 'node:url';
import { composeLevelTrainingSignedOwner, trainingCanonicalId } from '../compose_level_training_signed_owner.mjs';
import { trainingOwnerIds } from '../patch_nodered_training_registration_owner.mjs';
import { Harness, actor, booking, exercise, fixture, page } from './helpers/trainingRegistrationOwnerHarness.mjs';

const parentPath = process.env.LEVEL_TRAINING_EXACT_PARENT;
const reason = parentPath ? false : 'requires the locally retained TRAINING graph';
let cached;
function graphs() {
  if (!cached) {
    const bytes = readFileSync(parentPath);
    const parent = new Map(JSON.parse(bytes).map(node => [node.id, node]));
    const composed = composeLevelTrainingSignedOwner(bytes, 'level-training-signed-owner-20261210');
    const exact = new Map(composed.candidate.map(node => [node.id, node]));
    cached = { parent, exact, composed };
  }
  return cached;
}

const fprId = 'lk_residency_fpr_v5_gateway_20261205';
const productRouterId = 'lk_subscription_product_router_20260907';
const productFinishId = 'lk_subscription_product_finish_20260907';
const cupUrl = 'http://127.0.0.1:21001/api/internal/training-eligibility/evaluate';
const cupToken = 'synthetic-only-training-cup-token';
const ids = {
  provider_client_id:'00000000-0000-4000-8000-000000000101',
  provider_client_subscription_id:'00000000-0000-4000-8000-000000000102',
};
const product = {
  ...exercise.availableClientSubscriptions[0],
  clientId:ids.provider_client_id, clientSubscriptionId:ids.provider_client_subscription_id,
  subscriptionId:ids.provider_client_subscription_id,
};
const exactExercise = { ...exercise, availableClientSubscriptions:[product] };
const exactBooking = { ...booking, clientId:ids.provider_client_id, clientSubscriptionId:ids.provider_client_subscription_id };
const invoke = (node, h) => {
  const fn = new Function('msg', 'env', 'nodeCrypto', 'global', 'Date', 'node', 'flow',
    'splitCreateTimingCrypto', 'tournamentOwnerUrl', node.func);
  return msg => fn(msg, { get: key => h.env[key] }, crypto, {
    get: key => h.globals[key], set: (key, value) => { h.globals[key] = value; },
  }, h.Date, { id: node.id, warn() {}, error() {}, status() {} }, { get() {} }, crypto, { URL });
};

class ExactHarness extends Harness {
  constructor({ verdict = 'ALLOW', ...options } = {}) {
    super({
      profile:{id:ids.provider_client_id}, exercise:exactExercise, schedule:[exactExercise],
      ...options, env: {
        VIVA_TENANT_KEY: 'iSkq6G',
        LK_TRAINING_LEVEL_MODE: 'enforce',
        LK_TRAINING_LEVEL_CUP_ORIGIN: 'http://127.0.0.1:21001',
        LK_TRAINING_LEVEL_CUP_TOKEN: cupToken,
        LK_TRAINING_LEVEL_VIVA_TENANT: 'iSkq6G',
        LK_TRAINING_LEVEL_GROUP_TYPE_IDS: '605',
        ...options.env,
      },
    });
    this.verdict = verdict;
    this.productHops = 0;
    const { exact } = graphs();
    for (const mode of ['prepare', 'admit', 'read']) {
      this.functions['verify_' + mode] = invoke(exact.get(trainingOwnerIds[mode + 'Verify']), this);
    }
    for (const name of ['options', 'prepare', 'router', 'finalize']) {
      this.functions[name === 'router' ? 'canonical' : name] = invoke(exact.get(trainingCanonicalId(name)), this);
    }
    this.functions.router = invoke(exact.get(trainingOwnerIds.router), this);
    this.productRouter = invoke(exact.get(productRouterId), this);
    this.productFinish = invoke(exact.get(productFinishId), this);
  }

  http(msg) {
    if (msg.url === cupUrl) {
      this.options.beforeHttp?.(msg, this);
      this.calls.push({kind:'direction', method:msg.method, step:msg._subscriptionBooking?.step});
      const request = structuredClone(msg.payload);
      assert.equal(msg.method, 'POST');
      assert.equal(msg.followRedirects, false);
      assert.equal(msg.maxRedirects, 0);
      assert.equal(msg.headers.Authorization, undefined);
      assert.equal(msg.headers['x-cup-training-eligibility-token'], cupToken);
      assert.equal(request.targetScope, 'DIRECTION');
      assert.equal(request.vivaTypeId, 605);
      assert.equal(request.directionId, exactExercise.direction.id);
      assert.equal(request.clientId, ids.provider_client_id);
      const allow = this.verdict === 'ALLOW';
      msg.responseUrl = this.verdict === 'FOREIGN' ? cupUrl + '/wrong' : cupUrl;
      msg.statusCode = this.verdict === 'UNAVAILABLE' ? 503 : 200;
      msg.payload = {
        schemaVersion:2, targetScope:'DIRECTION', requestId:request.requestId, tenantId:'iSkq6G',
        typeId:605, directionId:request.directionId, enforced:true, shadow:false,
        decision:allow ? 'ALLOW' : 'DENY', code:allow ? 'ELIGIBLE' : 'OUT_OF_RANGE',
        retryable:false, rule:{minLevel:3,maxLevel:5.5}, evaluatedAt:new this.Date().toISOString(),
      };
      return;
    }
    if (msg.method === 'GET' && /\/subscriptions\?/.test(msg.url)) {
      this.calls.push({kind:'http', method:msg.method, url:msg.url, step:msg._subscriptionBooking?.step});
      msg.statusCode = 200;
      msg.responseUrl = msg.url;
      msg.payload = page([{ ...product, subscriptionId:product.clientSubscriptionId,
        status:'ACTIVE', visitsLeft:10, activationDate:'2034-01-02', expirationDate:'2036-01-01' }]);
      return;
    }
    super.http(msg);
    if (msg.method === 'POST' && msg.url.startsWith('https://api.vivacrm.ru') && this.bookings.length) {
      this.bookings = [structuredClone(exactBooking)];
    }
  }

  bindProduct(msg) {
    const identity = msg._subscriptionProduct;
    const ctx = msg._subscriptionBooking;
    assert.equal(ctx.step, 'lk1_product_identity');
    assert.equal(identity.caller, 'booking');
    assert.equal(identity.step, 'start');
    assert.equal(identity.authHeader, 'Bearer ' + actor);
    assert.equal(identity.actorClientId, ids.provider_client_id);
    assert.equal(identity.subscriptionId, ids.provider_client_subscription_id);
    ++this.productHops;
    for (let i=0; i<10; i++) {
      const out = this.productRouter(msg);
      const index = out.findIndex(Boolean);
      msg = out[index];
      if (index === 0) this.http(msg);
      else if (index === 1) {
        const key = msg.payload._id;
        const [kind,tenantKey,actorClientId,subscriptionId] = JSON.parse(key);
        const productId = this.options.badProduct ?? product.productId;
        msg.payload = kind === 'instance'
          ? [{_id:key,kind,tenantKey,actorClientId,subscriptionId,productId}]
          : [{_id:key,kind,tenantKey,productId,name:product.name}];
      } else if (index === 3) return this.productFinish(msg)[0];
      else assert.fail('product cache must stay read-only in this fixture, output ' + index);
    }
    assert.fail('product identity route did not finish');
  }

  prepareTraining() {
    return this.run('prepare',ids);
  }

  admitTraining({recovery_only} = {}) {
    if (!this.admissionBody) {
      const prepared = this.prepareTraining();
      assert.equal(prepared.statusCode,200);
      this.admissionBody = {...fixture.requests.admit,preparation:prepared.payload.preparation};
    }
    const body = this.admissionBody;
    const request_sha256 = this.contract.trHash(fixture.hashPrefixes.admit+JSON.stringify(this.contract.trRequest(body,true)));
    return this.run('admit', { ...ids, request_sha256, ...(recovery_only === undefined ? {} : {recovery_only}) }, body);
  }

  canonical(msg) {
    msg._msgid = 'synthetic-owner-msg';
    let outputs = this.functions.prepare(msg);
    if (outputs[1]) return outputs[1];
    msg = outputs[0];
    this.http(msg);
    for (let i=0; i<80; i++) {
      outputs = this.functions.canonical(msg);
      const index = outputs.findIndex(Boolean);
      assert.ok(index >= 0);
      msg = outputs[index];
      if (index === 4) return this.functions.finalize(msg)[1];
      if (index === 0) this.http(msg);
      else if (index === 1) this.mongo(msg, 'find');
      else if (index === 2) this.mongo(msg, 'insert');
      else if (index === 3) this.mongo(msg, 'update');
      else if (index === 7) msg = this.bindProduct(msg);
      else assert.fail('unexpected canonical output ' + index);
    }
    assert.fail('canonical route did not finish');
  }

  vivaWrites() {
    return this.calls.filter(row => row.method === 'POST'
      && row.url?.startsWith('https://api.vivacrm.ru'));
  }
}

test('exact overlay preserves FPR and the original ordinary and product edges', {skip:reason}, async () => {
  const {parent, exact, composed} = graphs();
  const changed = [...parent.values()].filter(node =>
    JSON.stringify(node) !== JSON.stringify(exact.get(node.id))).map(node => node.id).sort();
  assert.deepEqual(changed,['options','prepare','router'].map(trainingCanonicalId).sort());
  assert.equal(exact.size-parent.size,13);
  for (const [id,node] of exact) if (!parent.has(id)) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y), id + ' is a Node-RED flow node');
  }
  assert.deepEqual(exact.get(fprId),parent.get(fprId));
  assert.deepEqual(exact.get(productRouterId),parent.get(productRouterId));
  assert.deepEqual(exact.get(trainingCanonicalId('post')).wires,[[fprId]]);
  assert.deepEqual(exact.get(trainingCanonicalId('router')).wires,parent.get(trainingCanonicalId('router')).wires);
  assert.throws(() => composeLevelTrainingSignedOwner(Buffer.concat([composed.candidateBytes,Buffer.from('\n')]),'invalid-parent'),/parent digest/);

  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const fpr = new AsyncFunction('msg','env','node','fprHttps','fprUrl',exact.get(fprId).func);
  const h = new ExactHarness();
  const input = {
    req:{method:'POST',headers:{authorization:'Bearer '+actor,'idempotency-key':'synthetic-owner-op'}},
    payload:{exerciseId:fixture.ids.providerExerciseId,clientSubscriptionId:fixture.ids.providerClientSubscriptionId,
      operationId:'synthetic-owner-op',trainingRegistration:{schemaVersion:1}},
  };
  const emit = await fpr(input,{get(){throw Error('FPR must transparently pass this call');}}, {}, {}, {URL});
  assert.equal(emit[0],input);
  assert.equal(emit[1],null);
  assert.equal(h.capability().payload.policy,'TRAINING_LEGACY_V1');
});

test('exact signed legacy writer observes DIRECTION, commits one booking and recovers by original receipt', {skip:reason}, () => {
  const h = new ExactHarness();
  assert.equal(h.prepareTraining().statusCode,200);
  assert.equal(h.rows.size,0);
  const admitted = h.admitTraining();
  assert.equal(admitted.payload.status,'CONFIRMED',JSON.stringify({result:admitted.payload,trace:h.calls.map(c=>[c.kind,c.step])}));
  assert.equal(h.productHops,1);
  assert.equal(h.vivaWrites().length,1);
  assert.ok(h.calls.some(c=>c.kind==='direction'));
  assert.ok(h.calls.findIndex(c=>c.kind==='direction') < h.calls.findIndex(c=>c.kind==='insert' && c.step==='operation_insert'));
  const stoppedCalls = h.calls.length;
  assert.equal(h.run('read',ids).payload.status,'CONFIRMED');
  assert.equal(h.vivaWrites().length,1);
  assert.equal(h.productHops,1);
  assert.ok(!h.calls.slice(stoppedCalls).some(c=>c.kind==='direction'));
});

test('signed DENY, unavailability, mismatch and changed catalog product cannot write', {skip:reason}, () => {
  for(const options of [{verdict:'DENY'},{verdict:'FOREIGN'},{verdict:'UNAVAILABLE'},
    {badProduct:'9eb8a7a4-c195-492a-95e4-3fb82899ac11'}]){
    const h = new ExactHarness(options);
    const declined = h.admitTraining();
    assert.notEqual(declined.payload.status,'CONFIRMED');
    assert.equal(h.vivaWrites().length,0);
    assert.ok(!h.calls.some(c=>c.kind==='insert' && c.step==='operation_insert'));
  }
});

test('lost signed provider ACK stays UNKNOWN through recovery with no second booking or fresh policy check', {skip:reason}, () => {
  const h = new ExactHarness({loseProviderAck:true});
  assert.equal(h.admitTraining().payload.status,'UNKNOWN');
  assert.equal(h.vivaWrites().length,1);
  h.now += 121000;
  const before = h.calls.length;
  assert.equal(h.admitTraining({recovery_only:true}).payload.status,'UNKNOWN');
  assert.equal(h.vivaWrites().length,1);
  assert.equal(h.productHops,1);
  assert.ok(!h.calls.slice(before).some(call=>call.kind==='direction'));
});
