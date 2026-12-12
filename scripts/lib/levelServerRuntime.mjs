import { createTrainingBookingOwner } from './levelTrainingBookingOwner.mjs';
import { bindWholeCourtTarget } from './levelWholeCourtTarget.mjs';
import { createTrainingConnections } from './levelTrainingConnections.mjs';
import { createLevelWholeCourtRuntime } from './levelWholeCourtRuntime.mjs';
import { createCupTrainingOwner } from './levelCupTraining.mjs';
import { createPadelDayMutation } from './levelPadelDayOriginalMutation.mjs';

// Build only explicitly configured owners. A missing owner keeps its own route closed.
export function createLevelServerRuntime({ game, training, padelDay } = {}) {
  return Object.freeze({
    ...(game && game.mode !== 'off' ? createLevelWholeCourtRuntime(game) : {}),
    ...(training && training.mode !== 'off' ? { levelCupTrainingV1: createCupTrainingOwner(training) } : {}),
    ...(padelDay ? { padelDayOriginalMutationV1: createPadelDayMutation(padelDay) } : {}),
  });
}

// Concrete host wiring. Only explicitly provisioned owners are exposed.
// OFF does not open a DB connection, call a provider or publish a global.
export function createLevelHostRuntime({ game, training } = {}) {
  const out = {};
  if (game && game.mode !== 'off') {
    if (!['shadow', 'enforce'].includes(game.mode) || !game.mongoClient || typeof game.lookupActor !== 'function')
      throw Error('GAME_OWNER_UNAVAILABLE');
    Object.assign(out, createLevelWholeCourtRuntime(game));
  }
  if (training && training.mode !== 'off') {
    if (training.mode !== 'enforce') throw Error('TRAINING_OWNER_UNAVAILABLE');
    const adapters = createTrainingConnections(training);
    out.levelCupTrainingV1 = createCupTrainingOwner({ ...training, ...adapters });
  }
  return Object.freeze(out);
}

// Call before Node-RED starts. The host owns the repository lifetime and
// exposes only these two bound reads to the route.
export async function connectLevelServerOwners({ game, training, padelDay } = {}) {
  if (game && game.mode !== 'off' && game.checkoutEnv) {
    const target = bindWholeCourtTarget(game.checkoutEnv);
    if (game.tenantId !== undefined && target.tenantId !== game.tenantId) throw Error('GAME_OWNER_UNAVAILABLE');
    game = { ...game, ...target };
  }
  let configured = training;
  if (training?.mode === 'enforce') {
    if (training.assignment && training.writer) throw Error('TRAINING_OWNER_CONFLICT');
    const writer = training.assignment ? createTrainingBookingOwner(training) : training.writer;
    const repo = training.subscriptions;
    await repo.connectReadOnly();
    configured = { ...training, writer, subscriptions: Object.freeze({
      runtimeLatestCanonicalTargetSnapshot: repo.runtimeLatestCanonicalTargetSnapshot.bind(repo),
      runtimeInstanceByProviderIdentity: repo.runtimeInstanceByProviderIdentity.bind(repo),
    }) };
  }
  return Object.freeze({ ...createLevelHostRuntime({ game, training: configured }),
    ...(padelDay ? { padelDayOriginalMutationV1: createPadelDayMutation(padelDay) } : {}) });
}
