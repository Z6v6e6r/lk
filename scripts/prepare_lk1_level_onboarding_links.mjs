#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { verifyWorkspace } from "./verify_nodered_source_origin.mjs";
import { buildExactGraphContract, buildLevelOnboardingLinkCandidate } from "./nodered_reviewed_flow_deploy/runtime_contract.mjs";

const [workspace, extra] = process.argv.slice(2);
if (!workspace || extra) throw new Error("Usage: node scripts/prepare_lk1_level_onboarding_links.mjs /absolute/live-workspace");
const verified = verifyWorkspace(workspace);
const liveBytes = fs.readFileSync(verified.sourcePath);
const candidate = buildLevelOnboardingLinkCandidate(liveBytes);
const contract = buildExactGraphContract({ liveBytes, deploymentId: "lk1-level-onboarding-links", ...candidate });

const output = path.join(verified.workspace, "level-onboarding-links");
fs.mkdirSync(output, { mode: 0o700 });
fs.writeFileSync(path.join(output, "candidate.flow.json"), candidate.candidateBytes, { mode: 0o600, flag: "wx" });
fs.writeFileSync(path.join(output, "contract.json"), `${JSON.stringify(contract, null, 2)}\n`, { mode: 0o600, flag: "wx" });
process.stdout.write(`${JSON.stringify({
  output, deploymentId: contract.deploymentId,
  sourceSha256: contract.sourceSha256, candidateSha256: contract.candidateSha256,
  changedNodes: candidate.allowedChanges, addedNodeIds: candidate.allowedAdditionIds,
})}\n`);
