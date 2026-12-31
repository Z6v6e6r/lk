#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const getArg = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
};
const outArg = getArg("--out");
if (!outArg) {
  throw new Error("Usage: node scripts/build_rating_worker_release.mjs --out /absolute/release-dir");
}

const rootDir = process.cwd();
const outDir = path.resolve(outArg);
if (fs.existsSync(outDir)) throw new Error(`Release directory already exists: ${outDir}`);

const companionDir = outDir + "-fpr-start";
if (fs.existsSync(companionDir)) throw new Error("FPR companion directory already exists");

const files = [
  ["scripts/lib/ratingDataLock.mjs", "scripts/lib/ratingDataLock.mjs"],
  ["src/services/player-rating/fprLevelResults.ts", "src/services/player-rating/fprLevelResults.ts"],
  ["src/services/player-rating/fprTournamentRating.ts", "src/services/player-rating/fprTournamentRating.ts"],
  ["src/services/player-rating/fprRatingReplay.ts", "src/services/player-rating/fprRatingReplay.ts"],
  ["scripts/lib/fprLevelLedger.mjs", "scripts/lib/fprLevelLedger.mjs"],
  ["scripts/lib/ratingTransaction.mjs", "scripts/lib/ratingTransaction.mjs"],
  ["scripts/lib/fprLevelIdentity.mjs", "scripts/lib/fprLevelIdentity.mjs"],
  ["src/components/tournaments/fprFinalTable.ts", "src/components/tournaments/fprFinalTable.ts"],
  ["src/components/tournaments/fpr6x25.ts", "src/components/tournaments/fpr6x25.ts"],
  ["src/services/community-rating/fpr.ts", "src/services/community-rating/fpr.ts"],
  ['src/services/community-policy.ts', 'src/services/community-policy.ts'],
  ['src/services/community-rating/league.ts', 'src/services/community-rating/league.ts'],
  ['src/services/community-rating/timeForFriendsLeague.ts', 'src/services/community-rating/timeForFriendsLeague.ts'],
  ['src/utils/exerciseCategory.ts', 'src/utils/exerciseCategory.ts'],
  ['scripts/lib/communityPolicyProjection.mjs', 'scripts/lib/communityPolicyProjection.mjs'],
  ['scripts/lib/stationMessageOwner.mjs', 'scripts/lib/stationMessageOwner.mjs'],
  ['scripts/lib/stationMessageProof.mjs', 'scripts/lib/stationMessageProof.mjs'],
  ['scripts/lib/stationMessageRead.mjs', 'scripts/lib/stationMessageRead.mjs'],
  ['scripts/lib/stationMessageStream.mjs', 'scripts/lib/stationMessageStream.mjs'],
  ['scripts/lib/stationMessageHistory.mjs', 'scripts/lib/stationMessageHistory.mjs'],
  ['scripts/lib/stationMembershipLifetime.mjs', 'scripts/lib/stationMembershipLifetime.mjs'],
  ['scripts/lib/communitySchedule.mjs', 'scripts/lib/communitySchedule.mjs'],
  ["scripts/community_monthly_reports.mjs", "scripts/community_monthly_reports.mjs"],
  ["deploy/rating-worker/run-monthly-reports.sh", "deploy/rating-worker/run-monthly-reports.sh"],
  ["deploy/rating-worker/community-monthly-reports.service", "deploy/rating-worker/community-monthly-reports.service"],
  ["deploy/rating-worker/community-monthly-reports.timer", "deploy/rating-worker/community-monthly-reports.timer"],
  ["scripts/lib/communityMonthlyFinalization.mjs", "scripts/lib/communityMonthlyFinalization.mjs"],
  ["scripts/community_monthly_worker.mjs", "scripts/community_monthly_worker.mjs"],
  ["deploy/rating-worker/run-monthly.sh", "deploy/rating-worker/run-monthly.sh"],
  ["deploy/rating-worker/community-monthly.service", "deploy/rating-worker/community-monthly.service"],
  ["deploy/rating-worker/community-monthly.timer", "deploy/rating-worker/community-monthly.timer"],
  ["src/services/community-rating/pointsContract.ts", "src/services/community-rating/pointsContract.ts"],
  ["src/services/community-rating/points.ts", "src/services/community-rating/points.ts"],
  ["src/services/community-rating/pairPlaces.ts", "src/services/community-rating/pairPlaces.ts"],
  ["src/components/tournaments/americanoLab.ts", "src/components/tournaments/americanoLab.ts"],
  ["src/components/tournaments/tournamentLifecycle.ts", "src/components/tournaments/tournamentLifecycle.ts"],
  ["src/components/tournaments/tournamentManagerConfig.ts", "src/components/tournaments/tournamentManagerConfig.ts"],
  ["scripts/community_points.mjs", "scripts/community_points.mjs"],
  ["deploy/rating-worker/community-points.service", "deploy/rating-worker/community-points.service"],
  ["deploy/rating-worker/community-points.timer", "deploy/rating-worker/community-points.timer"],
  ["deploy/rating-worker/run-community-points.sh", "deploy/rating-worker/run-community-points.sh"],
  ["src/services/community-rating/monthly.ts", "src/services/community-rating/monthly.ts"],
  ["src/services/community-rating/monthlyContract.ts", "src/services/community-rating/monthlyContract.ts"],
  ["deploy/rating-worker/README.md", "deploy/rating-worker/README.md"],
  ["deploy/rating-worker/configure-runtime-env.mjs", "deploy/rating-worker/configure-runtime-env.mjs"],
  ["deploy/rating-worker/run-full.sh", "deploy/rating-worker/run-full.sh"],
  ["deploy/rating-worker/run-incremental.sh", "deploy/rating-worker/run-incremental.sh"],
  ["deploy/rating-worker/run-game-results.sh", "deploy/rating-worker/run-game-results.sh"],
  ["deploy/rating-worker/run-with-watchdog.sh", "deploy/rating-worker/run-with-watchdog.sh"],
  ["deploy/rating-worker/package.json", "package.json"],
  ["scripts/rating_worker.mjs", "scripts/rating_worker.mjs"],
  ["scripts/game_result_rating_worker.mjs", "scripts/game_result_rating_worker.mjs"],
  ["scripts/lib/vivaUserAgent.mjs", "scripts/lib/vivaUserAgent.mjs"],
  ["scripts/lib/communityRatingPostcheck.mjs", "scripts/lib/communityRatingPostcheck.mjs"],
  ["scripts/lib/gameResultRating.mjs", "scripts/lib/gameResultRating.mjs"],
  ["scripts/lib/ratingWorkerChildProcess.mjs", "scripts/lib/ratingWorkerChildProcess.mjs"],
  ["scripts/lib/tournamentCommunityContext.mjs", "scripts/lib/tournamentCommunityContext.mjs"],
  ["scripts/lib/timeForFriendsCommunityBackfill.mjs", "scripts/lib/timeForFriendsCommunityBackfill.mjs"],
  ["scripts/lib/timeForFriendsRuntimeRoster.mjs", "scripts/lib/timeForFriendsRuntimeRoster.mjs"],
  ["scripts/lib/timeForFriendsLeagueSources.mjs", "scripts/lib/timeForFriendsLeagueSources.mjs"],
  ["scripts/lib/tournamentFinalization.mjs", "scripts/lib/tournamentFinalization.mjs"],
  ["scripts/run_rating_worker_147.mjs", "scripts/run_rating_worker_147.mjs"],
  ["scripts/sync_training_visits_from_viva.mjs", "scripts/sync_training_visits_from_viva.mjs"],
  ["scripts/recalculate_community_rating.mjs", "scripts/recalculate_community_rating.mjs"],
  ["scripts/recalculate_community_rating_all.mjs", "scripts/recalculate_community_rating_all.mjs"],
  ["scripts/run_community_rating_recalc_147.mjs", "scripts/run_community_rating_recalc_147.mjs"],
  ["scripts/postcheck_community_rating_147.mjs", "scripts/postcheck_community_rating_147.mjs"],
  ["src/services/community-rating/aggregates.ts", "src/services/community-rating/aggregates.ts"],
  ["src/services/community-rating/calculations.ts", "src/services/community-rating/calculations.ts"],
  ["src/services/community-rating/contract.ts", "src/services/community-rating/contract.ts"],
  ["src/services/community-rating/facts.ts", "src/services/community-rating/facts.ts"],
  ["src/services/community-rating/index.ts", "src/services/community-rating/index.ts"],
  ["src/services/community-rating/persistence.ts", "src/services/community-rating/persistence.ts"],
  ["src/services/community-rating/recalculation.ts", "src/services/community-rating/recalculation.ts"],
  ["src/services/player-rating/ledger.ts", "src/services/player-rating/ledger.ts"],
  ["src/services/player-rating/tournamentExclusions.ts", "src/services/player-rating/tournamentExclusions.ts"],
  ["src/services/player-rating/tournamentExclusionGuard.ts", "src/services/player-rating/tournamentExclusionGuard.ts"],
];

const readVersion = (relativePath, pattern, label) => {
  const source = fs.readFileSync(path.join(rootDir, relativePath), "utf8");
  const match = source.match(pattern);
  if (!match?.[1]) throw new Error(`${label} not found in ${relativePath}`);
  return match[1];
};
const workerVersion = readVersion(
  "src/services/player-rating/ledger.ts",
  /PLAYER_RATING_WORKER_VERSION\s*=\s*["']([^"']+)/,
  "Worker version",
);
const gameResultWorkerVersion = readVersion(
  "scripts/game_result_rating_worker.mjs",
  /GAME_RESULT_RATING_WORKER_VERSION\s*=\s*["']([^"']+)/,
  "Game result worker version",
);
const communityCalculationVersion = readVersion(
  "src/services/community-rating/contract.ts",
  /COMMUNITY_RATING_CALCULATION_VERSION\s*=\s*["']([^"']+)/,
  "Community calculation version",
);

fs.mkdirSync(outDir, { recursive: false });
files.forEach(([sourcePath, targetPath]) => {
  const source = path.join(rootDir, sourcePath);
  const target = path.join(outDir, targetPath);
  if (!fs.existsSync(source)) throw new Error(`Release source missing: ${sourcePath}`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
});

[
  "deploy/rating-worker/run-community-points.sh",
  "deploy/rating-worker/run-monthly-reports.sh",
  "deploy/rating-worker/run-monthly.sh",
  "deploy/rating-worker/run-full.sh",
  "deploy/rating-worker/run-incremental.sh",
  "deploy/rating-worker/run-game-results.sh",
  "deploy/rating-worker/run-with-watchdog.sh",
  "scripts/run_community_rating_recalc_147.mjs",
  "scripts/postcheck_community_rating_147.mjs",
].forEach((relativePath) => fs.chmodSync(path.join(outDir, relativePath), 0o755));

const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
const manifestFiles = files.map(([, targetPath]) => ({
  path: targetPath,
  sha256: sha256(fs.readFileSync(path.join(outDir, targetPath))),
}));
const gitShaResult = spawnSync("git", ["rev-parse", "HEAD"], {
  cwd: rootDir,
  encoding: "utf8",
});
const gitStatusResult = spawnSync("git", ["status", "--porcelain"], {
  cwd: rootDir,
  encoding: "utf8",
});
const manifest = {
  releaseId: path.basename(outDir).replace(/^padlhub-rating-worker-/, ""),
  workerVersion,
  gameResultWorkerVersion,
  communityCalculationVersion,
  generatedAt: new Date().toISOString(),
  gitSha: gitShaResult.status === 0 ? gitShaResult.stdout.trim() : null,
  dirtyWorktree: gitStatusResult.status !== 0 || Boolean(gitStatusResult.stdout.trim()),
  files: manifestFiles,
};
fs.writeFileSync(
  path.join(outDir, "release-manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  { mode: 0o644 },
);
// Source-only previews can be dirty. A clean release must have a matching FPR
// companion outside the worker tree, so the existing worker inventory stays intact.
const fprStartDir = manifest.dirtyWorktree ? null : companionDir;
if (fprStartDir) {
  execFileSync(process.execPath, [
    "scripts/build_fpr_start_bootstrap.mjs", fprStartDir, "--worker", outDir,
  ], { cwd: rootDir, stdio: ["ignore", "ignore", "inherit"] });
}
console.log(JSON.stringify({
  ok: true,
  fprStartDir,
  outDir,
  ...manifest,
}, null, 2));
