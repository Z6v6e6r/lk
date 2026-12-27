// Offline verification only. Never load code from either release.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const tournamentModule = 'src/components/tournaments/fpr6x25.ts';
export const workerFiles = [
  'scripts/lib/ratingWorkerChildProcess.mjs', 'scripts/lib/ratingDataLock.mjs',
  'scripts/lib/fprLevelLedger.mjs', 'scripts/lib/fprLevelIdentity.mjs',
  'scripts/lib/tournamentFinalization.mjs', 'src/services/player-rating/fprRatingReplay.ts',
  'src/services/player-rating/ledger.ts', 'src/services/player-rating/fprTournamentRating.ts',
  'src/services/player-rating/fprLevelResults.ts', 'src/services/player-rating/tournamentExclusionGuard.ts',
  tournamentModule,
];
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function read(root, file) {
  const name = path.join(root, file);
  if (!lstatSync(name).isFile() || realpathSync(name) !== name) throw Error('Unsafe release file: ' + file);
  return readFileSync(name);
}

export function readWorkerPins(directory) {
  const root = realpathSync(directory);
  const manifest = JSON.parse(read(root, 'release-manifest.json'));
  if (manifest.dirtyWorktree !== false || !/^[a-f0-9]{40}$/.test(manifest.gitSha)) throw Error('Clean worker required');
  return Object.fromEntries(workerFiles.map(file => {
    const entries = manifest.files.filter(entry => entry.path === file);
    if (entries.length !== 1 || entries[0].sha256 !== sha256(read(root, file))) {
      throw Error('Worker manifest mismatch: ' + file);
    }
    return [file, entries[0].sha256];
  }));
}

export function verifyFprPair(worker, helper) {
  const pins = readWorkerPins(worker);
  const root = realpathSync(helper);
  const manifest = JSON.parse(read(root, 'release-manifest.json'));
  const code = read(root, 'bootstrap.mjs');
  if (manifest.sourceDirty !== false || !/^[a-f0-9]{40}$/.test(manifest.sourceCommit)
      || manifest.bootstrapSha256 !== sha256(code)) throw Error('Invalid bootstrap release');
  // esbuild emits this JSON constant for __FPR_START_WORKER_HASHES__. Fail closed on format drift.
  const definitions = [...code.toString().matchAll(/^var define_FPR_START_WORKER_HASHES_default = (\{.*\});$/gm)];
  if (definitions.length !== 1 || !isDeepStrictEqual(JSON.parse(definitions[0][1]), manifest.workerModules)) {
    throw Error('Bootstrap pins differ from manifest');
  }
  const changed = workerFiles.filter(file => manifest.workerModules?.[file] !== pins[file]);
  if (!isDeepStrictEqual(pins, manifest.workerModules)) throw Error('FPR_START_RUNTIME_CHANGED: ' + changed.join(', '));
  return { ok: true, files: workerFiles.length, bootstrapSha256: manifest.bootstrapSha256 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4) throw Error('Usage: node scripts/fpr_start_release.mjs WORKER HELPER');
  console.log(JSON.stringify(verifyFprPair(process.argv[2], process.argv[3])));
}
