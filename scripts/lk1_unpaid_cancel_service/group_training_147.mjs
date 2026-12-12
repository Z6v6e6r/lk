import { createHash } from 'node:crypto';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const originalFlow = '250d63a1337b7c155c277cad6580f8c57527473c4fb47ad1201ea35cbb79f494';
const originalGateway = '5aac02758bff01087d634e0126604e17670d143f0dfe7f0cd6fb549542fc434c';
const nextFlow = 'aa6df8e4c9e8d628b2c8a21f2eaab0869ee5bccf86b740220debb23f157e5560';
const nextGateway = '83fd04293cdcacbaa04717b42fad0bc21de1ad21ec08723a5e9bda3aa4196f2e';
const guardFile = 'lib/lk1LiveGatewayGuard.mjs';

// Called only after checking every file in the installed 147 profile.
export function groupTrainingGuard(installedGuard) {
  if (sha(installedGuard) !== '985d970803833fca39aac44b837a0714fac6eb77de67c55065bc61f1a0cd808d') {
    throw new Error('GROUP_TRAINING_GUARD_PREIMAGE');
  }
  const bytes = Buffer.from(installedGuard.toString('utf8')
    .replace(originalFlow, nextFlow).replace(originalGateway, nextGateway));
  if (sha(bytes) !== 'c937c263554dec24b159f87365b6499b802beea7b6c360b19a4d6476c2b95ef2') {
    throw new Error('GROUP_TRAINING_GUARD_DRIFT');
  }
  return bytes;
}

export function bindGroupTrainingWorker(payload, files) {
  const guard = groupTrainingGuard(payload.get(guardFile));
  payload.set(guardFile, guard);
  files[guardFile] = sha(guard);
}

// Node-RED saves a four-space serialization. The transport JSON has a different hash.
// Both launcher outputs are derived offline. Neither is written to the running host here.
export function prepareGroupTrainingProfiles(selector, candidateBytes) {
  if (sha(selector) !== '60d42b6a175e9fe892637d006b654125c115b4bd74034951b6ee9f3b14568329') {
    throw new Error('GROUP_TRAINING_SELECTOR_PREIMAGE');
  }
  const flow = JSON.parse(candidateBytes);
  const gateway = flow.find(row => row.id === 'lk_subscription_booking_router_20260804');
  if (sha(JSON.stringify(flow, null, 4)) !== nextFlow || sha(gateway.func) !== nextGateway) {
    throw new Error('GROUP_TRAINING_NATIVE_GRAPH_DRIFT');
  }
  // Keep the existing scope of the profile and require explicit equality for both revisions.
  const source = selector.toString('utf8');
  const anchor = ', "' + originalFlow + '"';
  const restored = ' || digest === "' + originalFlow + '"';
  const rollback = Buffer.from(source.replace(anchor, restored));
  const forward = Buffer.from(source.replace(anchor, restored + ' || digest === "' + nextFlow + '"'));
  if (sha(rollback) !== '077c348b5d9eb8ca7bb5acc46d69b4d97338042a31cb39c971b2620b84460818'
    || sha(forward) !== '917ed068396217d529172bf21fccbff48f43ffe913c9a9da401b63c126a5c453') {
    throw new Error('GROUP_TRAINING_SELECTOR_DRIFT');
  }
  return { forward, rollback };
}
