import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { GATEWAY_ID, PRODUCT_PATH, id } from './patch_live_subscription_product_identity.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const oldFinishGuard = 'const ok = msg.statusCode === 200 && msg.payload?.productId === identity?.productId;';
const newFinishGuard = "const ok = identity?.caller !== 'names' && msg.statusCode === 200 && msg.payload?.productId === identity?.productId;";
const wire = name => [id(name)];
const preimages = {
  entry: { wires: [wire('router')], hashes: ['c8eebfd3c376d979342fe0a91a98a7e4c6897516e5c59ece7298235515c1bdf5'] },
  router: { wires: ['http', 'find', 'update', 'finish', 'wait'].map(wire),
    hashes: ['d038f01b713a3b70b5df262b6a4b8d803a03e0af279e8bab12c9b46157b507c7'] },
  finish: { wires: [[GATEWAY_ID], wire('response'), wire('debug')], hashes: [
    'b79961891ce09b4b23f932e0f25ba20c5719c5eecfeb39692a6be090d9de1a81',
    '9a4aefe5764e37985d1e29ea7b8ffda32ab1903e4275e83a6cd6bc917427d72b',
  ] },
};

export function composeSubscriptionNameBatchArtifacts(liveBytes, expectedSourceSha256) {
  if (digest(liveBytes) !== expectedSourceSha256) throw new Error('Subscription name batch flow preimage drift');
  const flow = JSON.parse(liveBytes.toString());
  if (!Array.isArray(flow)) throw new Error('Expected full Node-RED flow');
  const routes = flow.filter(node => node?.type === 'http in' && node.method === 'get' && node.url === PRODUCT_PATH);
  if (routes.length !== 1 || routes[0].id !== id('get') || routes[0].d === true || routes[0].disabled === true
    || JSON.stringify(routes[0].wires) !== JSON.stringify([[id('entry')]])) throw new Error('Subscription product GET route drift');
  for (const [name, preimage] of Object.entries(preimages)) {
    const node = flow.find(item => item?.id === id(name));
    if (node?.type !== 'function' || node.d === true || node.disabled === true || node.outputs !== preimage.wires.length
      || JSON.stringify(node.wires) !== JSON.stringify(preimage.wires)
      || typeof node.func !== 'string' || !preimage.hashes.includes(digest(node.func))) {
      throw new Error(`Subscription name batch node preimage drift: ${name}`);
    }
    // Preserve the installed singular DTO, including production's optional product identity.
    if (name === 'finish') {
      if (node.func.split(oldFinishGuard).length !== 2) throw new Error('Subscription product finish guard drift');
      node.func = node.func.replace(oldFinishGuard, newFinishGuard);
    } else {
      node.func = fs.readFileSync(new URL(`./nodered_subscription_product_nodes/${name}.js`, import.meta.url), 'utf8');
    }
    new Function('msg', 'global', node.func);
  }
  const candidateBytes = Buffer.from(`${JSON.stringify(flow, null, 2)}\n`);
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'lk1-subscription-name-batch',
    allowedChanges: Object.keys(preimages).map(name => ({ id: id(name), fields: ['func'] })), allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}

function main(args) {
  if (args.length !== 4 || args[0] !== '--workspace' || args[2] !== '--output') {
    throw new Error('Usage: --workspace ABS_PRIVATE_LIVE_WORKSPACE --output ABS_NEW_PRIVATE_DIRECTORY');
  }
  const { workspace, sourcePath, sourceSha256 } = verifyWorkspace(args[1], { quiet: true });
  const output = args[3];
  const parent = path.dirname(output);
  const repo = fs.realpathSync(new URL('..', import.meta.url));
  if (!path.isAbsolute(output) || path.resolve(output) !== output || fs.realpathSync(parent) !== parent
    || output.startsWith(`${workspace}/`) || output.startsWith(`${repo}/`)) {
    throw new Error('Expected a new output directory outside the repository and live workspace');
  }
  const { candidateBytes, contract } = composeSubscriptionNameBatchArtifacts(fs.readFileSync(sourcePath), sourceSha256);
  fs.mkdirSync(output, { mode: 0o700 });
  fs.writeFileSync(path.join(output, 'flows.candidate.json'), candidateBytes, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(output, 'contract.json'), `${JSON.stringify(contract, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ sourceSha256, candidateSha256: digest(candidateBytes), changedNodes: 3 }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
