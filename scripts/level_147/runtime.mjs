import { connectLevelServerOwners } from '../lib/levelServerRuntime.mjs';
import { connectPadelDay } from './padelDay.mjs';

// Never expose DB handles, tokens, the callback writer or the unfiltered host
// configuration to a flow. Build a new context before starting the runtime.
export async function connectLevel147({ game, training, padelDay, existing = {} } = {}) {
  const functions = {
    ...await connectLevelServerOwners({ game, training }),
    ...(padelDay ? connectPadelDay(padelDay) : {}),
  };
  for (const name of Object.keys(functions)) {
    if (name in existing) throw Error('LEVEL_OWNER_CONFLICT');
  }
  return Object.freeze({ ...existing, ...functions });
}
