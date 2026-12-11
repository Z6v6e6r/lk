import { once } from './compose.mjs';

// The live worker already runs ENFORCE_NEW. Installing LEVEL must not silently
// start cancellations for Orbit visits. Recovery of existing INTENTs stays in
// its own scan ahead of new rows, including after a later Orbit rollback.
export function preserveCohort(runner) {
  const marker = '          return operations.find(query).sort({ _id: 1 }).limit(limit).toArray();';
  const visit = '        visit: async op => {';
  const restricted = once(runner, marker, `          if (phase === 'UNCLAIMED') query['lk1.decision.subscriptionVisitCount'] = 0;
` + marker);
  return once(restricted, visit, visit + `
          if (phase === 'UNCLAIMED' && op.lk1?.decision?.subscriptionVisitCount !== 0) return;`);
}
