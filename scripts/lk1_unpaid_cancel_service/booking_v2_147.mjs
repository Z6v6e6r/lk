import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const guard = 'lib/lk1LiveGatewayGuard.mjs';
const gameSeat = '25f797847160325420dbae438a94af3a87cf302b6050a4c8bbb94c19b1abca95';
const serving = 'fbccb47f79e9c0f7ceec8caf2c19e784a15eeb3c7240f3c2145c1660a8308666';
const servingRouter = '96c563dd3d170624d41a5b87f4204cc1680a691d01dad4eb46763280937c4607';
const target = '89f2891dd3932ae799045341e7474c486dd35645d926f9648cc05ec08ba47af5';
const targetRouter = '7e1f034de0ad7829b36cfbee0b69c97c1388a0599acb19adc5e7f74bf55fe668';

// Reproduce the serving SUB-HUB guard before changing its two pinned digests.
// The remaining 13 files retain the deployed game-seat profile.
export function bindBookingV2Worker(payload, files) {
  const prior = payload.get(guard);
  if (!prior || digest(prior) !== '9cfec7516152651428da8a20fa1f5707e53fb6838ff0df1c9f4e33b1a6b90994'
    || files[guard] !== digest(prior)) throw Error('BOOKING_V2_WORKER_PREIMAGE');
  const current = prior.toString().replace(gameSeat, serving);
  if (digest(current) !== '2883bf40894688225a8519246bcf531ae8b8690790f8b5e1c68a4bdff29fb3b9') {
    throw Error('BOOKING_V2_SERVING_DRIFT');
  }
  const next = Buffer.from(current.replace(serving, target).replace(servingRouter, targetRouter));
  if (digest(next) !== '351a18fc9b68e176dfa34ce39796a31ef29fb02492f8b6b3769d2a19ce27d92e') {
    throw Error('BOOKING_V2_WORKER_DRIFT');
  }
  payload.set(guard, next);
  files[guard] = digest(next);
}

// No host access. Both copies are built only from the reviewed private preimages.
export function prepareBookingV2Profiles(selector, sourceBytes, candidateBytes) {
  if (digest(selector) !== 'd4665230a467ae08d2bf93f4c79ef8c5bcd90b4cab552240081e9dfc851d2461') {
    throw Error('BOOKING_V2_SELECTOR_PREIMAGE');
  }
  for (const [bytes, graph, router] of [[sourceBytes, serving, servingRouter], [candidateBytes, target, targetRouter]]) {
    if (digest(bytes) !== graph) throw Error('BOOKING_V2_GRAPH_DRIFT');
    const node = JSON.parse(bytes).find(n => n.id === 'lk_subscription_booking_router_20260804');
    if (!node?.func || digest(node.func) !== router) throw Error('BOOKING_V2_ROUTER_DRIFT');
  }
  const anchor = 'digest === "' + serving + '"';
  const forward = Buffer.from(selector.toString().replace(anchor, anchor + ' || digest === "' + target + '"'));
  if (digest(forward) !== '9ff0f2daca4654d0bb6d27a85a20daedfb5921a1bbd19a98321f788e86445f20') {
    throw Error('BOOKING_V2_SELECTOR_DRIFT');
  }
  return { forward, rollback: Buffer.from(selector) };
}
