import { createHash } from 'node:crypto';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const guardFile = 'lib/lk1LiveGatewayGuard.mjs';
const previous = 'aa6df8e4c9e8d628b2c8a21f2eaab0869ee5bccf86b740220debb23f157e5560';
const previousRouter = '83fd04293cdcacbaa04717b42fad0bc21de1ad21ec08723a5e9bda3aa4196f2e';
const disk = '25f797847160325420dbae438a94af3a87cf302b6050a4c8bbb94c19b1abca95';
const router = '96c563dd3d170624d41a5b87f4204cc1680a691d01dad4eb46763280937c4607';

// Preserve the installed group-training profile and the existing worker protocol.
export function bindGameSeatWorker(payload, files) {
  const before = payload.get(guardFile);
  if (sha(before) !== 'c937c263554dec24b159f87365b6499b802beea7b6c360b19a4d6476c2b95ef2') {
    throw Error('GAME_SEAT_WORKER_PREIMAGE');
  }
  const after = Buffer.from(before.toString().replace(previous, disk).replace(previousRouter, router));
  if (sha(after) !== '9cfec7516152651428da8a20fa1f5707e53fb6838ff0df1c9f4e33b1a6b90994') {
    throw Error('GAME_SEAT_WORKER_DRIFT');
  }
  payload.set(guardFile, after);
  files[guardFile] = sha(after);
}

export function prepareGameSeatProfiles(selector, candidateBytes) {
  if (sha(selector) !== '917ed068396217d529172bf21fccbff48f43ffe913c9a9da401b63c126a5c453') {
    throw Error('GAME_SEAT_SELECTOR_PREIMAGE');
  }
  const graph = JSON.parse(candidateBytes);
  if (sha(JSON.stringify(graph, null, 4)) !== disk
    || sha(graph.find(n => n.id === 'lk_subscription_booking_router_20260804').func) !== router) {
    throw Error('GAME_SEAT_GRAPH_DRIFT');
  }
  const anchor = 'digest === "' + previous + '"';
  const forward = Buffer.from(selector.toString().replace(anchor, anchor + ' || digest === "' + disk + '"'));
  if (sha(forward) !== '7d656e51d259efd0439368baa9dd5440ad10b65401a2c3822ea59657e95b76b1') {
    throw Error('GAME_SEAT_SELECTOR_DRIFT');
  }
  return { forward, rollback: selector };
}
