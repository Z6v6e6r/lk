import { releaseArtifactNames, releaseFeatures, validateBundleRuntimeConfig } from "./lib/build-env.mjs";
import { createHash } from "node:crypto";
import { constants, copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { readRepositoryProvenance } from "./lib/release-provenance.mjs";

function formatUtcStamp(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  const seconds = String(date.getUTCSeconds()).padStart(2, "0");
  return `${year}${month}${day}T${hours}${minutes}${seconds}Z`;
}

const outDir = process.argv[2];
const fileName = process.argv[3] ?? "release.json";

if (!outDir) {
  console.error("Usage: node scripts/write-release.mjs <outDir> [fileName]");
  process.exit(1);
}

const now = new Date();
const version = (process.env.LK_RELEASE_VERSION || "").trim() || formatUtcStamp(now);
let provenance;
try {
  provenance = readRepositoryProvenance(process.cwd());
} catch (error) {
  console.warn(`Git provenance is unavailable: ${error.message}`);
  provenance = {
    sourceCommit: null,
    sourceBranch: null,
    sourceDirty: true,
  };
}
const payload = {
  version,
  generatedAt: now.toISOString(),
  sourceCommit: provenance.sourceCommit,
  sourceBranch: provenance.sourceBranch,
  sourceDirty: provenance.sourceDirty,
};

const cwd = process.cwd();
const targetDir = resolve(cwd, outDir);
const targetFile = resolve(targetDir, fileName);

await mkdir(targetDir, { recursive: true });
if (fileName === "release.json" || fileName === "release-dev.json") {
  const files = releaseArtifactNames(fileName);
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  const [mode, previousDir, expectedHash, changedNames, ...extra] = process.argv.slice(4);
  const changed = new Set(changedNames?.split(",") ?? []);
  let prior;
  if (mode === "--inherit") {
    if (!previousDir || resolve(previousDir) === targetDir || !expectedHash || !changed.size || changed.size >= files.length || extra.length
      || [...changed].some(name => !files.includes(name))) throw new Error("Invalid widget allowlist");
    const bytes = await readFile(resolve(previousDir, fileName));
    if (digest(bytes) !== expectedHash) throw new Error("Previous manifest digest mismatch");
    prior = JSON.parse(bytes.toString("utf8"));
    if (!prior.version || prior.sourceDirty !== false || !/^[a-f0-9]{40}$/.test(prior.sourceCommit)) {
      throw new Error("Invalid previous release");
    }
    payload.inheritedRelease = prior.version;
    payload.inheritedManifestSha256 = expectedHash;
    payload.changedAssets = [...changed].sort();
  } else {
    // The full npm pipeline always emits the root first, then all overlays.
    // Standalone builds must explicitly bind to their immutable preimage.
    const build = fileName === "release.json" ? "build:prod" : "build:dev:bundles";
    if (mode || process.env.npm_lifecycle_event !== build) throw new Error("Run npm run " + build + " or use --inherit");
  }
  const firstBuild = prior ? null : (await stat(resolve(targetDir, files[0]))).mtimeMs;
  payload.assetSources = {};
  for (const name of files) {
    const target = resolve(targetDir, name);
    if (firstBuild !== null && (await stat(target)).mtimeMs < firstBuild) throw new Error("Stale overlay: " + name);
    if (prior && !changed.has(name)) {
      try {
        await copyFile(resolve(previousDir, name), target, constants.COPYFILE_EXCL);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
    const bytes = await readFile(target);
    const sha256 = digest(bytes);
    const errors = validateBundleRuntimeConfig(bytes.toString("utf8"), name);
    if (errors.length) throw new Error(errors.join("\n"));
    const old = prior?.assetSources?.[name];
    const requiredMarkers = [...new Set([...releaseFeatures(name), ...(old?.requiredMarkers ?? [])])];
    if (requiredMarkers.some(marker => !bytes.includes(marker))) throw new Error("Inherited feature lost: " + name);
    let sourceCommit = provenance.sourceCommit;
    if (prior && !changed.has(name)) {
      if (sha256 !== digest(await readFile(resolve(previousDir, name))) || (old && old.sha256 !== sha256)) {
        throw new Error("Inherited widget changed: " + name);
      }
      sourceCommit = old?.sourceCommit ?? prior.sourceCommit;
    }
    payload.assetSources[name] = { sourceCommit, sha256, requiredMarkers };
  }
}
await writeFile(targetFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

console.log(`Release manifest written to ${targetFile}`);
