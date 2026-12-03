import { createHash } from 'node:crypto';
import { levelGroupCheckoutSource, patchLevelManagedBookingSource } from './lib/levelGroupBookingSources.mjs';
import { composeLevelPadelDayGuard } from './lib/levelPadelDayBookingSources.mjs';
import { TRIAL_BOOKING_ID, TRIAL_ROUTE, trialGroupNodes } from './prepare_trial_group_eligibility_candidate.mjs';

export const LEVEL_GROUP_ROUTE = '/lk/level-group-bookings';
const trialPrefix = 'lk_trial_group_20261002_';
const levelPrefix = 'lk_level_group_local_v1_';
const digest = value => createHash('sha256').update(value).digest('hex');

function composeLevelObservationHttp(flow) {
  const additions = [];
  const routeWriters = new Map([
    [TRIAL_BOOKING_ID, 'lk_subscription_booking_http_20260804'],
    [trialPrefix + 'router', trialPrefix + 'http'],
    [levelPrefix + 'router', levelPrefix + 'http'],
  ]);
  const existing = new Map(flow.map(node => [node.id, node]));
  const routed = flow.map(router => {
    const httpId = routeWriters.get(router.id);
    if (!httpId) return router;
    const http = existing.get(httpId);
    const route = router.id + '_training_observe';
    const request = route + '_request';
    const catchId = route + '_catch';
    if (router.wires?.[0]?.length !== 1 || router.wires[0][0] !== httpId
      || http?.type !== 'http request' || http.z !== router.z || http.senderr !== true
      || http.wires?.[0]?.length !== 1 || http.wires[0][0] !== router.id
      || [route, request, catchId].some(id => existing.has(id))) {
      throw new Error('LEVEL group booking observation transport drift: ' + router.id);
    }
    // Keep an observation timeout out of the existing Viva and booking transport.
    const func = "const step = msg._subscriptionBooking?.step;\n"
      + "if (!['level_group_checkout_evaluate', 'level_group_managed_target', 'level_group_managed_evaluate'].includes(step)) return [null, msg];\n"
      + "if (env.get('LK_TRAINING_LEVEL_MODE') === 'shadow') msg.requestTimeout = 1200;\n"
      + "return [msg, null];";
    const x = Number(router.x) || 900;
    const y = Number(router.y) || 120;
    additions.push(
      { id: route, type: 'function', z: router.z, name: 'Isolate LEVEL observation transport',
        func, outputs: 2, noerr: 0, initialize: '', finalize: '', libs: [], x: x + 250, y: y - 70,
        wires: [[request], [httpId]] },
      { id: request, type: 'http request', z: router.z, name: 'LEVEL observation HTTP',
        method: 'use', ret: 'obj', paytoqs: 'ignore', url: '', senderr: true, persist: false, authType: '',
        insecureHTTPParser: false, x: x + 480, y: y - 70, wires: [[router.id]] },
      { id: catchId, type: 'catch', z: router.z, name: 'Resume on LEVEL observation transport error',
        scope: [request], uncaught: false, x: x + 480, y: y - 105, wires: [[router.id]] },
    );
    return { ...router, wires: [[route], ...router.wires.slice(1)] };
  });
  return routed.concat(additions);
}

export function composeLevelGroupBookingCandidate(flow, expected) {
  const managed = flow.find(node => node.id === TRIAL_BOOKING_ID);
  const trial = flow.find(node => node.id === trialPrefix + 'router');
  const mongo = flow.find(node => node.id === trialPrefix + 'find');
  if (new Set(flow.map(node => node.id)).size !== flow.length
    || flow.some(node => node.id.startsWith(levelPrefix) || node.url === LEVEL_GROUP_ROUTE)
    || managed?.type !== 'function' || trial?.type !== 'function' || mongo?.operation !== 'find'
    || managed.disabled === true || managed.d === true || trial.disabled === true || trial.d === true
    || digest(managed.func) !== expected.managed || digest(trial.func) !== expected.trial
    || !flow.some(node => node.id === mongo.clientNode && node.type === 'mongodb4-client')) {
    throw new Error('LEVEL group booking requires pinned managed and trial writers with the existing checkout store');
  }
  const rewrite = id => id.startsWith(trialPrefix) ? levelPrefix + id.slice(trialPrefix.length) : id;
  const localNodes = trialGroupNodes(trial.z, mongo.clientNode).map(node => ({
    ...node, id: rewrite(node.id),
    wires: node.wires.map(pin => pin.map(rewrite)),
    ...(node.scope ? { scope: node.scope.map(rewrite) } : {}),
    ...(node.url === TRIAL_ROUTE ? { url: LEVEL_GROUP_ROUTE } : {}),
    ...(node.id === trial.id ? { func: levelGroupCheckoutSource(trial.func, managed.func) } : {}),
  }));
  const managedFunc = patchLevelManagedBookingSource(managed.func);
  const trialFunc = levelGroupCheckoutSource(trial.func);
  for (const source of [managedFunc, trialFunc, localNodes.find(node => node.id === levelPrefix + 'router').func]) {
    new Function('msg', 'global', 'node', 'env', source);
  }
  const candidate = flow.map(node => node === managed ? { ...node, func: managedFunc }
    : node === trial ? { ...node, func: trialFunc } : node).concat(localNodes);
  return composeLevelPadelDayGuard(composeLevelObservationHttp(candidate));
}
