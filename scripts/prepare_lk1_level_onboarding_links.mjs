#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyWorkspace } from "./verify_nodered_source_origin.mjs";
import { composeMonthlyFriendshipPromo } from "./compose_monthly_friendship_promo.mjs";
import {
  assertLevelOnboardingReleaseLinks, buildExactGraphContract, buildLevelOnboardingLinkCandidate,
  validateReviewedFlowContract,
} from "./nodered_reviewed_flow_deploy/runtime_contract.mjs";

export function prepareOnboardingLinks(liveBytes, { withMonthlyPromo = false } = {}) {
  if (typeof withMonthlyPromo !== "boolean") throw new Error("withMonthlyPromo must be a boolean");
  // The promo is pinned to the original graph. Validate that transformation
  // before migrating the wires and bind both changes to the same live bytes.
  const promo = withMonthlyPromo ? composeMonthlyFriendshipPromo(liveBytes, "monthly-friendship-promo") : null;
  const candidate = buildLevelOnboardingLinkCandidate(promo?.candidateBytes ?? liveBytes);
  const deploymentId = promo ? "lk1-level-links-monthly-promo" : "lk1-level-onboarding-links";
  const allowedChanges = [
    ...candidate.allowedChanges,
    ...(promo?.contract.allowedChanges ?? []).map(({ id }) => ({ id, fields: ["func"] })),
  ];
  const contract = buildExactGraphContract({ liveBytes, deploymentId, ...candidate, allowedChanges });
  validateReviewedFlowContract({ liveBytes, candidateBytes: candidate.candidateBytes, contract });
  assertLevelOnboardingReleaseLinks({ liveBytes, candidateBytes: candidate.candidateBytes });
  return { ...candidate, allowedChanges, contract };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [workspace, option, ...extra] = process.argv.slice(2);
  if (!workspace || (option !== undefined && option !== "--with-monthly-promo") || extra.length) {
    throw new Error("Usage: node scripts/prepare_lk1_level_onboarding_links.mjs /absolute/live-workspace [--with-monthly-promo]");
  }
  const verified = verifyWorkspace(workspace);
  const liveBytes = fs.readFileSync(verified.sourcePath);
  const candidate = prepareOnboardingLinks(liveBytes, { withMonthlyPromo: option === "--with-monthly-promo" });
  const { contract } = candidate;
  if (contract.sourceSha256 !== verified.sourceSha256) throw new Error("Verified workspace source changed");
  const output = path.join(verified.workspace, "level-onboarding-links");
  fs.mkdirSync(output, { mode: 0o700 });
  fs.writeFileSync(path.join(output, "candidate.flow.json"), candidate.candidateBytes, { mode: 0o600, flag: "wx" });
  fs.writeFileSync(path.join(output, "contract.json"), `${JSON.stringify(contract, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  process.stdout.write(`${JSON.stringify({
    output, deploymentId: contract.deploymentId,
    sourceSha256: contract.sourceSha256, candidateSha256: contract.candidateSha256,
    changedNodes: candidate.allowedChanges, addedNodeIds: candidate.allowedAdditionIds,
  })}\n`);
}
