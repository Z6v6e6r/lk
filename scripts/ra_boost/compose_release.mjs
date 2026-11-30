#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeRaBoostArtifacts } from '../patch_live_lk1_ra_boost_parity.mjs';
import { composeRaBoostCheckout } from '../patch_nodered_ra_boost_checkout.mjs';
import { readFinalGraph } from './finalize_graph.mjs';

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

/**
 * Apply the two reviewed semantic deltas in order:
 *   1. #539 ordinary-RA parity for the exact weekly product;
 *   2. #540 private commercial checkout tab.
 * The #539 composer enforces its reviewed 5 825-node preimage; this wrapper never
 * relaxes that guard.
 */
export function composeRaBoostRelease(preimageBytes, deploymentId = 'ra-boost-release') {
  const preimageSha256 = sha256(preimageBytes);
  const parity = composeRaBoostArtifacts(preimageBytes);
  const checkout = composeRaBoostCheckout(parity.candidateBytes, deploymentId);
  return {
    preimageSha256,
    parity,
    checkout,
    candidateBytes: checkout.candidateBytes,
    candidateSha256: sha256(checkout.candidateBytes),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [preimagePath, outputDir, ...extra] = process.argv.slice(2);
  if (!preimagePath || !outputDir || extra.length) {
    console.error('Usage: node scripts/ra_boost/compose_release.mjs PREIMAGE.flow.json NEW_PRIVATE_OUTPUT_DIR');
    process.exitCode = 2;
  } else {
    try {
      const preimage = fs.readFileSync(preimagePath);
      const result = composeRaBoostRelease(preimage);
      const output = path.resolve(outputDir);
      const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
      if (output === repo || output.startsWith(repo + path.sep)) throw new Error('OUTPUT_MUST_BE_OUTSIDE_REPOSITORY');
      if (fs.existsSync(output)) throw new Error('OUTPUT_ALREADY_EXISTS');
      fs.mkdirSync(output, { mode: 0o700 });
      const candidatePath = path.join(output, 'candidate.flow.json');
      fs.writeFileSync(candidatePath, result.candidateBytes, { mode: 0o600, flag: 'wx' });
      fs.writeFileSync(path.join(output, 'contract.json'),
        JSON.stringify({ parity: result.parity.contract, checkout: result.checkout.contract }, null, 2) + '\n',
        { mode: 0o600, flag: 'wx' });
      const parameters = readFinalGraph(candidatePath, path.resolve(preimagePath));
      parameters.final.preimageSha256 = result.preimageSha256;
      parameters.final.checkoutCandidateSha256 = result.candidateSha256;
      fs.writeFileSync(path.join(output, 'parameters.json'),
        JSON.stringify(parameters, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      console.log(JSON.stringify({ output, preimageSha256: result.preimageSha256,
        candidateSha256: result.candidateSha256, warnings: parameters.warnings }, null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
