import { createLevelWholeCourtRuntime } from './levelWholeCourtRuntime.mjs';
import { createCupTrainingOwner } from './levelCupTraining.mjs';
import { createPadelDayMutation } from './levelPadelDayOriginalMutation.mjs';

// Build only explicitly configured owners. A missing owner keeps its own route closed.
export function createLevelServerRuntime({ game, training, padelDay } = {}) {
  return Object.freeze({
    ...(game ? createLevelWholeCourtRuntime(game) : {}),
    ...(training ? { levelCupTrainingV1: createCupTrainingOwner(training) } : {}),
    ...(padelDay ? { padelDayOriginalMutationV1: createPadelDayMutation(padelDay) } : {}),
  });
}
