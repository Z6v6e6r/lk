import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { buildLk147StationChatPhotos } from './lib/lk147StationChatPhotos.mjs';

const [sourcePath, expectedFlowSha256, outputDir] = process.argv.slice(2);
if (![sourcePath, outputDir].every(value => value && path.isAbsolute(value))) {
  throw new Error('Usage: node scripts/prepare_lk147_station_chat_photos.mjs ABSOLUTE_FLOW EXPECTED_SHA ABSOLUTE_NEW_OUTPUT');
}
process.umask(0o077);
const build = () => {
  const { flow, changedIds, addedIds } = buildLk147StationChatPhotos(fs.readFileSync(sourcePath), { expectedFlowSha256 });
  const bytes = JSON.stringify(flow, null, 4) + '\n';
  const metadata = {
    status: 'LOCAL_CANDIDATE',
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    sourceDirty: Boolean(execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()),
    expectedFlowSha256,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    nodes: flow.length, changedIds, addedIds,
  };
  fs.mkdirSync(outputDir, { mode: 0o700 });
  fs.writeFileSync(path.join(outputDir, 'flows.json'), bytes, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(outputDir, 'manifest.json'), JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(metadata));
};
try {
  build();
} catch (error) {
  // JSON parser errors can echo a fragment of the private preimage.
  console.error(/^LK147_[A-Z_]+$/.test(error?.message) ? error.message : 'LK147_STATION_PHOTO_BUILD_FAILED');
  process.exitCode = 1;
}
