import { createHash } from 'node:crypto';
import { levelGroupCheckoutSource, patchLevelManagedBookingSource } from './lib/levelGroupBookingSources.mjs';
import { TRIAL_BOOKING_ID, TRIAL_ROUTE, trialGroupNodes } from './prepare_trial_group_eligibility_candidate.mjs';

export const LEVEL_GROUP_ROUTE = '/lk/level-group-bookings';
const trialPrefix = 'lk_trial_group_20261002_';
const levelPrefix = 'lk_level_group_local_v1_';
const digest = value => createHash('sha256').update(value).digest('hex');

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
  return flow.map(node => node === managed ? { ...node, func: managedFunc }
    : node === trial ? { ...node, func: trialFunc } : node).concat(localNodes);
}
