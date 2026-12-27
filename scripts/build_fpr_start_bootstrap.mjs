import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { readRepositoryProvenance } from './lib/release-provenance.mjs';
import { readWorkerPins, sha256, tournamentModule, verifyFprPair, workerFiles } from './fpr_start_release.mjs';

const { positionals, values: { worker, fpr6x25 } } = parseArgs({
  allowPositionals: true, options: { worker: { type: 'string' }, fpr6x25: { type: 'string' } },
});
const [output] = positionals;
if (positionals.length !== 1 || !output || fs.existsSync(output)) throw Error('New output directory required');
if (worker === '' || (fpr6x25 !== undefined && (!worker || !/^[a-f0-9]{40}$/.test(fpr6x25)))) {
  throw Error('An alternate fpr6x25 requires --worker DIR and --fpr6x25 FULL_COMMIT');
}
const provenance = readRepositoryProvenance(process.cwd());
if (provenance.sourceDirty) throw Error('Clean source required');
const workerModules = Object.fromEntries(workerFiles.map(file => [file, sha256(fs.readFileSync(file))]));
const plugins = [];
if (fpr6x25) {
  // Compatibility workers can retain a previous tournament engine. Use reviewed Git bytes,
  // never bundle an arbitrary file from a downloaded worker or simply copy its checksum.
  execFileSync('git', ['merge-base', '--is-ancestor', fpr6x25, provenance.sourceCommit]);
  const contents = execFileSync('git', ['show', fpr6x25 + ':' + tournamentModule]);
  workerModules[tournamentModule] = sha256(contents);
  plugins.push({ name: 'worker-tournament-source', setup(builder) {
    builder.onLoad({ filter: /\/components\/tournaments\/fpr6x25\.ts$/ }, args => {
      if (args.path !== path.resolve(tournamentModule)) throw Error('Unexpected tournament source');
      return { contents, loader: 'ts', resolveDir: path.dirname(args.path) };
    });
  } });
}
if (worker) {
  const pins = readWorkerPins(worker);
  const changed = workerFiles.filter(file => workerModules[file] !== pins[file]);
  if (changed.length) throw Error('Worker differs from reviewed source: ' + changed.join(', '));
}
const result = await build({
  entryPoints: ['scripts/fpr_start_bootstrap_cli.mjs'], bundle: true, platform: 'node', format: 'esm',
  packages: 'external', write: false, plugins, define: { __FPR_START_WORKER_HASHES__: JSON.stringify(workerModules) },
});
const code = result.outputFiles[0].contents;
const manifest = {
  sourceCommit: provenance.sourceCommit, sourceDirty: false, bootstrapSha256: sha256(code), workerModules,
  ...(fpr6x25 ? { sourceComposition: { helperGit: provenance.sourceCommit, fpr6x25Git: fpr6x25 } } : {}),
};
fs.mkdirSync(output, { mode: 0o700 });
fs.writeFileSync(path.join(output, 'bootstrap.mjs'), code, { mode: 0o600, flag: 'wx' });
fs.writeFileSync(path.join(output, 'release-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
if (worker) verifyFprPair(worker, output);
console.log(JSON.stringify(manifest));
