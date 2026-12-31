import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const builderPath = path.join(repoRoot, "scripts/build_rating_worker_release.mjs");

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

test("rating-worker release packages the Viva User-Agent helper used by attendance sync", (t) => {
  const tempRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "padlhub-rating-worker-release-test-")),
  );
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  const releaseDir = path.join(tempRoot, "padlhub-rating-worker-test");
  const buildResult = spawnSync(
    process.execPath,
    [builderPath, "--out", releaseDir],
    {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 5 * 1024 * 1024,
    },
  );
  assert.equal(
    buildResult.status,
    0,
    [buildResult.stderr, buildResult.stdout].filter(Boolean).join("\n"),
  );

  const manifestPath = path.join(releaseDir, "release-manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const { fprStartDir } = JSON.parse(buildResult.stdout);
  if (manifest.dirtyWorktree) {
    assert.equal(fprStartDir, null);
  } else {
    assert.equal(fprStartDir, releaseDir + "-fpr-start");
    const verify = spawnSync(process.execPath, ["scripts/fpr_start_release.mjs", releaseDir, fprStartDir],
      { cwd: repoRoot, encoding: "utf8" });
    assert.equal(verify.status, 0, verify.stderr);
    assert.equal(JSON.parse(verify.stdout).files, 11);
  }
  const helperRelativePath = "scripts/lib/vivaUserAgent.mjs";
  const helperPath = path.join(releaseDir, helperRelativePath);
  const helperEntries = manifest.files.filter(({ path: filePath }) => filePath === helperRelativePath);

  assert.equal(helperEntries.length, 1);
  assert.equal(fs.existsSync(helperPath), true);
  assert.equal(helperEntries[0].sha256, sha256File(helperPath));
  for (const relative of ["scripts/lib/ratingDataLock.mjs", "src/components/tournaments/fpr6x25.ts", "src/services/community-rating/fpr.ts"]) {
    const entry = manifest.files.find(({ path: filePath }) => filePath === relative);
    assert.ok(entry, `FPR runtime dependency missing: ${relative}`);
    assert.equal(entry.sha256, sha256File(path.join(releaseDir, relative)));
  }

  const runtimeRosterRelativePath = "scripts/lib/timeForFriendsRuntimeRoster.mjs";
  const runtimeRosterPath = path.join(releaseDir, runtimeRosterRelativePath);
  const runtimeRosterEntries = manifest.files.filter(({ path: filePath }) => filePath === runtimeRosterRelativePath);
  assert.equal(runtimeRosterEntries.length, 1);
  assert.equal(fs.existsSync(runtimeRosterPath), true);
  assert.equal(runtimeRosterEntries[0].sha256, sha256File(runtimeRosterPath));

  const mongodbStubDir = path.join(releaseDir, "node_modules/mongodb");
  fs.mkdirSync(mongodbStubDir, { recursive: true });
  fs.writeFileSync(
    path.join(mongodbStubDir, "package.json"),
    `${JSON.stringify({ name: "mongodb", private: true, type: "module", exports: "./index.mjs" })}\n`,
  );
  fs.writeFileSync(path.join(mongodbStubDir, "index.mjs"), "export class MongoClient {}\n");

  const attendanceSyncPath = path.join(releaseDir, "scripts/sync_training_visits_from_viva.mjs");
  const importResult = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `await import(${JSON.stringify(pathToFileURL(attendanceSyncPath).href)});`,
    ],
    {
      cwd: releaseDir,
      encoding: "utf8",
    },
  );
  assert.equal(
    importResult.status,
    0,
    [importResult.stderr, importResult.stdout].filter(Boolean).join("\n"),
  );
  const workerImport = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "--eval",
    `await import(${JSON.stringify(pathToFileURL(path.join(releaseDir, "scripts/rating_worker.mjs")).href)});
     await import("./src/services/community-rating/points.ts");`],
  { cwd: releaseDir, encoding: "utf8" });
  assert.equal(workerImport.status, 0, [workerImport.stderr, workerImport.stdout].filter(Boolean).join("\n"));
});

test("rating-worker release packages the community postcheck and watchdog helpers", (t) => {
  const tempRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "padlhub-rating-worker-postcheck-release-test-")),
  );
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  const releaseDir = path.join(tempRoot, "padlhub-rating-worker-test");
  const buildResult = spawnSync(
    process.execPath,
    [builderPath, "--out", releaseDir],
    {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 5 * 1024 * 1024,
    },
  );
  assert.equal(
    buildResult.status,
    0,
    [buildResult.stderr, buildResult.stdout].filter(Boolean).join("\n"),
  );

  const manifest = JSON.parse(fs.readFileSync(path.join(releaseDir, "release-manifest.json"), "utf8"));
  const helperRelativePath = "scripts/lib/communityRatingPostcheck.mjs";
  const helperPath = path.join(releaseDir, helperRelativePath);
  const postcheckSource = fs.readFileSync(path.join(releaseDir, "scripts/postcheck_community_rating_147.mjs"), "utf8");
  const helperEntries = manifest.files.filter(({ path: filePath }) => filePath === helperRelativePath);

  assert.equal(helperEntries.length, 1);
  assert.equal(fs.existsSync(helperPath), true);
  assert.equal(helperEntries[0].sha256, sha256File(helperPath));
  assert.equal(
    postcheckSource.includes('from "./lib/communityRatingPostcheck.mjs"'),
    true,
    "postcheck script should import communityRatingPostcheck helper",
  );

  [
    "src/services/player-rating/tournamentExclusions.ts",
    "src/services/player-rating/tournamentExclusionGuard.ts",
    "src/services/community-policy.ts",
    "src/services/community-rating/league.ts",
    "src/utils/exerciseCategory.ts",
    "scripts/lib/communityPolicyProjection.mjs",
    "scripts/lib/stationMessageOwner.mjs",
    "scripts/lib/stationMessageProof.mjs",
    "scripts/lib/stationMessageRead.mjs",
    "scripts/lib/stationMessageStream.mjs",
    "scripts/lib/stationMessageHistory.mjs",
    "scripts/lib/stationMembershipLifetime.mjs",
    "scripts/lib/communitySchedule.mjs",
    "scripts/community_monthly_reports.mjs",
    "deploy/rating-worker/run-monthly-reports.sh",
    "deploy/rating-worker/community-monthly-reports.service",
    "deploy/rating-worker/community-monthly-reports.timer",
    "scripts/community_monthly_worker.mjs",
    "scripts/lib/communityMonthlyFinalization.mjs",
    "src/services/community-rating/monthly.ts",
    "src/services/community-rating/monthlyContract.ts",
    "deploy/rating-worker/run-monthly.sh",
    "deploy/rating-worker/community-monthly.service",
    "deploy/rating-worker/community-monthly.timer",
    "deploy/rating-worker/run-with-watchdog.sh",
    "scripts/lib/ratingWorkerChildProcess.mjs",
  ].forEach((relativePath) => {
    const entries = manifest.files.filter(({ path: filePath }) => filePath === relativePath);
    assert.equal(entries.length, 1, `${relativePath} should be packaged once`);
    assert.equal(fs.existsSync(path.join(releaseDir, relativePath)), true);
    assert.equal(entries[0].sha256, sha256File(path.join(releaseDir, relativePath)));
  });
  // Loading the packaged pure owner catches missing transitive helpers that a manifest-only check misses.
  const stationOwnerImport = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval",
      `const owner = await import(${JSON.stringify(pathToFileURL(path.join(releaseDir, "scripts/lib/stationMessageOwner.mjs")).href)}); if (typeof owner.advanceStationMessage !== "function") throw new Error("STATION_OWNER_EXPORT_MISSING");`],
    { cwd: releaseDir, encoding: "utf8" },
  );
  assert.equal(stationOwnerImport.status, 0,
    [stationOwnerImport.stderr, stationOwnerImport.stdout].filter(Boolean).join("\n"));
  assert.notEqual(fs.statSync(path.join(releaseDir, "deploy/rating-worker/run-monthly.sh")).mode & 0o111, 0, "systemd entrypoint must be executable");
  assert.notEqual(
    fs.statSync(path.join(releaseDir, "deploy/rating-worker/run-with-watchdog.sh")).mode & 0o111,
    0,
    "packaged watchdog should be executable",
  );
});

test("FPR release rejects a worker-only ledger upgrade, forged pins and file drift", async (t) => {
  const { verifyFprPair, workerFiles, sha256 } = await import("../fpr_start_release.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fpr-pair-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const helper = path.join(root, "helper");
  fs.mkdirSync(helper);
  const files = workerFiles.map(file => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), file);
    return { path: file, sha256: sha256(file) };
  });
  const worker = { gitSha: "a".repeat(40), dirtyWorktree: false, files };
  const saveWorker = () => fs.writeFileSync(path.join(root, "release-manifest.json"), JSON.stringify(worker));
  saveWorker();
  const workerModules = Object.fromEntries(files.map(f => [f.path, f.sha256]));
  const code = "var define_FPR_START_WORKER_HASHES_default = " + JSON.stringify(workerModules) + ";\n";
  const manifest = { sourceCommit: "b".repeat(40), sourceDirty: false, workerModules, bootstrapSha256: sha256(code) };
  const saveHelper = () => fs.writeFileSync(path.join(helper, "release-manifest.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(helper, "bootstrap.mjs"), code);
  saveHelper();
  const check = () => verifyFprPair(root, helper);
  assert.equal(check().files, 11);
  const ledger = files.find(f => f.path === "scripts/lib/fprLevelLedger.mjs");
  fs.writeFileSync(path.join(root, ledger.path), "upgraded");
  assert.throws(check, /Worker manifest mismatch/);
  ledger.sha256 = sha256("upgraded");
  saveWorker();
  assert.throws(check, /FPR_START_RUNTIME_CHANGED: scripts\/lib\/fprLevelLedger/);
  workerModules[ledger.path] = ledger.sha256;
  saveHelper();
  assert.throws(check, /pins differ/);
  fs.appendFileSync(path.join(helper, "bootstrap.mjs"), "// changed");
  assert.throws(check, /Invalid bootstrap/);
  files.push(ledger);
  saveWorker();
  assert.throws(check, /Worker manifest mismatch/);
});
