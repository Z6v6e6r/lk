import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const id = suffix => 'pd5245_' + suffix;
const tab = 'lk_padel_day_5245';
const guardRoute = '/lk/padel-day/guard';
const levelRequest = id('level_evaluate');
const levelCatch = id('level_evaluate_catch');
const padelDayProvider = () => read('../nodered_level_group_nodes/padelDayProvider.js');
const vivaUserAgentHeader = { keyType: 'other', keyValue: 'User-Agent', valueType: 'other', valueValue: 'PadlHub-LK/1.0' };

const guardNodes = [
  ['guard_in', 'http in', [['guard_prepare']]],
  ['guard_prepare', 'function', [['profile_request'], ['guard_http_response']], 'prepare'],
  ['profile_request', 'http request', [['profile_resolve']]],
  ['profile_resolve', 'function', [['bookings_request'], ['guard_http_response']], 'profile'],
  ['bookings_request', 'http request', [['bookings_resolve']]],
  ['bookings_resolve', 'function', [['exercise_request'], ['guard_http_response']], 'bookings'],
  ['exercise_request', 'http request', [['exercise_resolve']]],
  ['exercise_resolve', 'function', [['lock_adapt'], ['guard_http_response']], 'exercise'],
  ['lock_adapt', 'function', [['lock_mongo']]],
  ['lock_mongo', 'mongodb4', [['lock_response']]],
  ['lock_response', 'function', [['guard_http_response']], 'response'],
  ['guard_http_response', 'http response', []],
];

function assertGuardPath(flow) {
  const byId = new Map(flow.map(node => [node.id, node]));
  const post = flow.filter(node => node.type === 'http in' && node.method === 'post' && node.url === guardRoute);
  const guard = byId.get(id('guard_in'));
  if (post.length !== 1 || post[0] !== guard || byId.get(tab)?.disabled === true
    || byId.get(tab)?.type !== 'tab' || byId.has(levelRequest) || byId.has(levelCatch)) {
    throw new Error('LEVEL Padel Day guard drift');
  }
  for (const [suffix, type, output, source] of guardNodes) {
    const node = byId.get(id(suffix));
    if (node?.z !== tab || node.type !== type || node.disabled === true || node.d === true
      || !isDeepStrictEqual(node.wires, output.map(wires => wires.map(id)))
      || (type === 'function' && node.outputs !== output.length)
      || (type === 'http request' && (node.method !== 'use' || node.url !== '' || node.ret !== 'obj'
        || node.paytoqs !== 'ignore' || node.senderr !== true || node.persist !== false
        || node.authType !== '' || node.tls || node.proxy || node.insecureHTTPParser
        || ![[], [vivaUserAgentHeader]].some(headers => isDeepStrictEqual(node.headers ?? [], headers))))
      || (source && node.func !== read('../nodered_padel_day_nodes/fn_padel_day_guard_' + source + '.js'))) {
      throw new Error('LEVEL Padel Day guard drift: ' + suffix);
    }
  }
  for (const [upstream, , [[downstream] = []]] of guardNodes) {
    if (!downstream || downstream === 'guard_http_response') continue;
    const inbound = flow.filter(node => node.wires?.flat().includes(id(downstream)));
    if (inbound.length !== 1 || inbound[0].id !== id(upstream)) {
      throw new Error('LEVEL Padel Day guard ingress drift: ' + downstream);
    }
  }
  const adapt = byId.get(id('lock_adapt'));
  const lock = byId.get(id('lock_mongo'));
  if (adapt.func !== 'const query = msg.query || {};\nconst update = msg.payload || {};\n'
    + 'msg.payload = [query, update, { upsert: true }];\ndelete msg.query;\nreturn msg;'
    || lock.operation !== 'updateOne' || lock.collection !== 'lk_padel_day_transactions'
    || byId.get(lock.clientNode)?.type !== 'mongodb4-client') {
    throw new Error('LEVEL Padel Day lock store drift');
  }
  return byId;
}

export function composeLevelPadelDayGuard(flow) {
  if (!flow.some(node => node.url === guardRoute || node.id === id('lock_mongo'))) return flow;
  const byId = assertGuardPath(flow);
  const profile = byId.get(id('profile_resolve'));
  const exercise = byId.get(id('exercise_resolve'));
  const identity = `
if (['shadow', 'enforce'].includes(env.get('LK_TRAINING_LEVEL_MODE'))
  && typeof profile.phone === 'string' && profile.phone.trim() && profile.phone.trim().length <= 40
  && clientId.length <= 120 && context.tenantKey === 'iSkq6G'
  && levelPadelDayProviderVerified('https://api.vivacrm.ru/end-user/api/v1/iSkq6G/profile')) {
  msg._levelPadelDayActor = { clientId, phone: profile.phone.trim(), tenantKey: context.tenantKey };
}
`;
  const profileFunc = padelDayProvider() + '\n' + profile.func.replace('msg.padelDay = { ...context, clientId };',
    identity + '\nmsg.padelDay = { ...context, clientId };');
  const resume = 'const levelPadelDayIdentity = msg._levelPadelDayActor;\n'
    + 'delete msg._levelPadelDayActor;\n'
    + 'const levelPadelDayResuming = Boolean(msg._levelPadelDayRead);\n'
    + 'if (levelPadelDayResuming) {\n  const stop = levelPadelDayRestore();\n  if (stop) return stop;\n}\n';
  const beforeLock = 'if (!levelPadelDayResuming) {\n'
    + '  const level = levelPadelDayBeforeLock(context, exercise, levelPadelDayIdentity);\n  if (level) return level;\n}\n';
  const exerciseFunc = [read('../nodered_level_group_nodes/eligibility.js'), padelDayProvider(),
    read('../nodered_level_group_nodes/padelDay.js'), resume,
    exercise.func.replace('const now = new Date();', beforeLock + '\nconst now = new Date();')].join('\n');
  for (const source of [profileFunc, exerciseFunc]) new Function('msg', 'global', 'node', 'env', source);
  return flow.map(node => node === profile ? { ...node, func: profileFunc }
    : node === exercise ? { ...node, func: exerciseFunc, outputs: 3, wires: [...node.wires, [levelRequest]] }
    : node).concat(
    { id: levelRequest, type: 'http request', z: tab, name: 'Evaluate LEVEL before Padel Day lock',
      method: 'use', ret: 'obj', paytoqs: 'ignore', url: '', senderr: true, persist: false,
      authType: '', insecureHTTPParser: false, x: 2160, y: 170, wires: [[exercise.id]] },
    { id: levelCatch, type: 'catch', z: tab, name: 'Resume Padel Day after LEVEL transport error',
      scope: [levelRequest], uncaught: false, x: 2160, y: 210, wires: [[exercise.id]] },
  );
}
