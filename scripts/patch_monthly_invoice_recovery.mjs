import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { monthlyAtomicRecovery, monthlyPollRecovery } from './lib/monthlyInvoiceRecovery.mjs';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

// Pin the entire installed nodes, including quota implementation, ports and owner wiring.
const targets = [
  ['piter_atomic_router_20260903','9b1e520ac9066c07b95663487717f42dab99993e528e2abce4ac8bc50e324d5c',monthlyAtomicRecovery],
  ['subscription_poll_admit_20260914','39bc6aa05af1a859d2535c947cdd7170494df5cab4e2e7c8e6d9e55058cfd8d0',monthlyPollRecovery],
];
export function upgradeMonthlyInvoices(liveBytes, deploymentId) {
  const graph = JSON.parse(liveBytes.toString('utf8'));
  for (const [id, pin, upgrade] of targets) {
    const matches = graph.filter(n => n.id === id);
    if (matches.length !== 1 || createHash('sha256').update(JSON.stringify(matches[0])).digest('hex') !== pin)
      throw Error('MONTHLY_INVOICE_PREIMAGE_DRIFT');
    matches[0].func = upgrade(matches[0].func);
    new Function('msg','global','env','node',matches[0].func);
  }
  const candidateBytes = Buffer.from(JSON.stringify(graph,null,4));
  const contract = buildExactGraphContract({ liveBytes,candidateBytes,deploymentId,
    allowedChanges:targets.map(([id]) => ({id,fields:['func']})), allowedAdditionIds:[] });
  validateReviewedFlowContract({ liveBytes,candidateBytes,contract });
  return {candidateBytes,contract};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [input, output, deploymentId, ...extra] = process.argv.slice(2);
  if (!input || !output || !deploymentId || extra.length) throw Error('Usage: <verified workspace> <new directory> <deployment id>');
  const {workspace} = verifyWorkspace(input);
  const bytes = fs.readFileSync(path.join(workspace,'input/source.flow.json'));
  const {candidateBytes,contract} = upgradeMonthlyInvoices(bytes,deploymentId);
  fs.mkdirSync(output,{mode:0o700});
  fs.writeFileSync(path.join(output,'flows.json'),candidateBytes,{mode:0o600,flag:'wx'});
  fs.writeFileSync(path.join(output,'flow-contract.json'),JSON.stringify(contract,null,2),{mode:0o600,flag:'wx'});
}
