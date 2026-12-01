import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { composeLk147StationPhotoWorker } from './lib/lk147StationPhotoWorker.mjs';

const [base, output] = process.argv.slice(2);
if (![base, output].every(value => value && path.isAbsolute(value))) {
  throw new Error('Usage: node scripts/prepare_lk147_station_photo_worker.mjs ABSOLUTE_BASE_RELEASE ABSOLUTE_NEW_OUTPUT');
}
process.umask(0o077);
const source = process.cwd();
const git = (...args) => execFileSync('git', args, { cwd: source, encoding: 'utf8' }).trim();
if (git('status', '--porcelain')) throw new Error('LK147_WORKER_SOURCE_DIRTY');
const { files, manifest } = composeLk147StationPhotoWorker({ base, source, sourceCommit: git('rev-parse', 'HEAD') });
fs.mkdirSync(output, { mode: 0o700 });
for (const [relative, file] of files) {
  const target = path.join(output, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, file.bytes, { flag: 'wx', mode: file.mode });
}
fs.writeFileSync(path.join(output,'release-manifest.json'), JSON.stringify(manifest,null,2) + '\n', { flag:'wx' });
console.log(JSON.stringify({ releaseId:manifest.releaseId, files:files.size, composition:manifest.composition }));
