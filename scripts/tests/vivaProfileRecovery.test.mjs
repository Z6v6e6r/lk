import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { composeProfileRecovery, ids, route } from '../patch_nodered_viva_profile_recovery.mjs';
import { validateReviewedFlowContract } from '../nodered_reviewed_flow_deploy/runtime_contract.mjs';

const clientNode = '4e820638cc39c730';
const base = [{ id: clientNode, type: 'mongodb4-client', dbName: 'games' },
  { id: '77859abc9f190e6b', clientNode, type: 'mongodb4', collection: 'lk_games', mode: 'collection', operation: 'find' }];
const build = (nodes) => composeProfileRecovery(Buffer.from(JSON.stringify(nodes)), 'fixture-read');
const { candidate, contract } = build(base);
const fn = id => new Function('msg', 'env', 'context', 'nodeCrypto', candidate.find(n => n.id === id).func);
const verify = fn(ids.verify), respond = fn(ids.result);
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const values = { KEY_ID: 'fixture', ISSUER: 'api', AUDIENCE: 'lk1',
  PUBLIC_KEY_PEM: publicKey.export({ type: 'spki', format: 'pem' }) };
const env = { get: k => values[k.replace(/^LK2_BOOKED_OPERATION_DELEGATION_/, '')] };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

function request(overrides = {}, header = {}, changes = {}) {
  const operationId = crypto.randomUUID(), correlation = crypto.randomUUID();
  const body = { contractVersion: 1, operationId, phoneE164: '+7' + '0'.repeat(10),
    providerClientId: crypto.randomUUID(), ...changes };
  const now = Math.floor(Date.now() / 1000);
  const claims = { contract_version: 1, scope: 'viva.profile.recovery.check', method: 'POST', path: route,
    tenant_key: 'local-padel', provider_tenant: 'iSkq6G', correlation_id: correlation,
    request_sha256: crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex'),
    iss: 'api', aud: 'lk1', sub: 'lk2-api', iat: now, nbf: now, exp: now + 30, jti: operationId, ...overrides };
  const input = encode({ alg: 'RS256', typ: 'phub-viva-profile-recovery+jwt', kid: 'fixture', ...header }) + '.' + encode(claims);
  const token = input + '.' + crypto.sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
  return { payload: body, req: { method: 'POST', originalUrl: route, body, headers: {
    authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-correlation-id': correlation,
  } } };
}

test('additive graph is bound to the existing games source, only verified requests reach the aggregate', () => {
  assert.deepEqual(candidate.slice(0,base.length),base);
  assert.deepEqual(candidate.filter(n => n.wires?.flat().includes(ids.read)).map(n=>n.id), [ids.verify]);
  const read = candidate.find(n => n.id === ids.read);
  assert.equal(read.clientNode,clientNode);
  assert.equal(read.operation,'aggregate');
  assert.equal(read.output,'toArray');
  assert.deepEqual(candidate.find(n => n.id === ids.error).scope,[ids.read,ids.verify]);
  for (const url of [route.toUpperCase()+'/', '/lk/integrations/v1/:thing', '/lk/*']) {
    assert.throws(() => build([...base,{id:'collision', type:'http in', url}]),/COLLISION/);
  }
  assert.throws(() => build([...base,{id:'dangling', wires:[[ids.read]]}]),/COLLISION/);
  assert.throws(() => build([{...base[0],dbName:'other'},base[1]]),/SOURCE/);
  assert.throws(() => validateReviewedFlowContract({ liveBytes:Buffer.from(JSON.stringify(base)),
    candidateBytes:Buffer.from(JSON.stringify(candidate.map(n => n === read ? {...n,operation:'updateOne'} : n))), contract }));
});

test('one signed read per window with bounded raw source, no game writes, no retry', () => {
  const msg = request(), replay = structuredClone(msg), context = new Map();
  const [query, failure] = verify(msg,env,context,crypto);
  assert.equal(failure,null);
  assert.equal(query.req.headers.authorization,undefined);
  assert.equal(query.req.body,undefined);
  const [pipeline, options] = query.payload;
  assert.deepEqual(options,{maxTimeMS:1500,allowDiskUse:false,readPreference:'primary',readConcern:{level:'majority'}});
  const source = JSON.stringify(pipeline);
  assert.ok(!source.includes(query.proof.phoneE164) && !source.includes(query.proof.providerClientId));
  for (const field of ['$metadata.organizerId','$metadata.organizerPhoneNorm','$metadata.organizerPhone','$participants','$organizer'])
    assert.ok(source.includes(field));
  assert.deepEqual(pipeline.at(-1).$facet.results.at(-1),{$limit:1501});
  assert.doesNotMatch(JSON.stringify(pipeline),/\$(out|merge|lookup|function|where)"/);
  assert.equal(verify(replay,env,context,crypto)[1].statusCode,429);
  assert.equal(verify(request(),env,context,crypto)[1].statusCode,429);
});

test('rejects actor scopes, expiry, unbound fields, wrong tenant, method, signature or proof before Mongo', () => {
  const now = Math.floor(Date.now()/1000);
  for (const msg of [
    ...[{scope:'booking'}, {sub:'other'}, {aud:'other'}, {iss:'other'}, {path:'/other'}, {method:'GET'},
      {tenant_key:'other'}, {provider_tenant:'other'}, {jti:crypto.randomUUID()}, {correlation_id:crypto.randomUUID()},
      {exp:now}, {iat:now+5,nbf:now+5}, {exp:now+90}, {extra:true}].map(x => request(x)),
    ...[{alg:'none'}, {typ:'other'}, {kid:'other'}].map(x=>request({},x)),
    ...[{phoneE164:{$ne:''}}, {phoneE164:'invalid'}, {providerClientId:'invalid'}, {extra:'private'}].map(x=>request({},{},x)),
    ...[m=>delete m.req.headers.authorization, m=>m.req.headers.authorization+='x', m=>m.req.method='GET',
      m=>m.req.originalUrl+='?extra=true', m=>m.payload.providerClientId=crypto.randomUUID()].map(edit=>{
      const m=request();edit(m);return m;
    }),
  ]) {
    const [query, failure] = verify(msg,env,new Map(),crypto);
    assert.equal(query,null);
    assert.ok([401,403].includes(failure.statusCode));
    assert.deepEqual(failure.payload,{code:'RECOVERY_CHECK_REJECTED'});
  }
});

test('only a complete result for a live operation can clear the veto, including an empty match', () => {
  const [query] = verify(request(),env,new Map(),crypto);
  const phone = query.proof.phoneE164, id = query.proof.providerClientId;
  const person = { phone, id };
  const formatted = '8 (' + '0'.repeat(3) + ') ' + '0'.repeat(7);
  const other = { phone: '+71' + '0'.repeat(9), id: crypto.randomUUID() };
  const row = (...people) => ({ people });
  const result = results => ({source:[{present:1}],results});
  for (const [rows, verdict] of [
    [[], 'CLEAR'], [[row(other)], 'CLEAR'], [[row({phone:formatted,id:id.toUpperCase()})], 'CLEAR'],
    [[row({...person,phoneNorm:other.phone})],'CONFLICT'], [[row(person,{phone, id:other.id})], 'CONFLICT'],
    [[row({phoneNorm:phone,clientId:other.id})], 'CONFLICT'], [[row({...person,playerId:other.id})],'CONFLICT'],
    [[row({phone})], 'INCOMPLETE'], [[row(null)], 'INCOMPLETE'], [[row({phone:{}})], 'INCOMPLETE'],
    [[row()], 'INCOMPLETE'], [Array(500).fill(row(person,person)),'CLEAR'],
    [Array(501).fill(row(person)),'INCOMPLETE'], [Array(1501).fill(row(other)),'INCOMPLETE'],
  ]) {
    const response = respond({...query,payload:[result(rows)]});
    assert.equal(response.statusCode,200);
    assert.equal(response.headers['cache-control'],'no-store');
    assert.equal(response.payload,JSON.stringify({contractVersion:1,operationId:query.operationId,verdict}));
    assert.equal(response.proof,undefined);
  }
  for(const delta of [{error:{message:'private'}},{validUntil:0},{payload:[]},{payload:[{source:[],results:[]}]},
    {payload:[result([]),result([])]}]) {
    const response = respond({...query,payload:[result([])],...delta});
    assert.equal(response.statusCode,503);
    assert.deepEqual(response.payload,{code:'RECOVERY_CHECK_UNAVAILABLE'});
  }
});
