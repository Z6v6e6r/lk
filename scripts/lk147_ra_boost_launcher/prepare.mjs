import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const [selectorPath, profilesPath, sourceFlowPath, candidateFlowPath, output, ...extra] = process.argv.slice(2);
assert.ok(extra.length === 0 && [selectorPath, profilesPath, sourceFlowPath, candidateFlowPath, output]
  .every(value => value && path.isAbsolute(value)), 'Expected four absolute input files and a new private output directory');
const parent = fs.realpathSync(path.dirname(output));
assert.equal(fs.statSync(parent).mode & 0o777, 0o700, 'Output parent must be private');
const repo = fs.realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const relative = path.relative(repo, path.resolve(output));
assert.ok(relative.startsWith(`..${path.sep}`), 'Output must be outside the repository');
assert.ok(!fs.existsSync(output), 'Output directory already exists');
const oldHash = '456695d4998b56f814d69ddc0bb22a2868e97448388cd8038c9b9ba59ec28dbc';
const before = 'f8a6e1d4732dabab8f4997dd281470b014e63636ad5234aeaa852d0ac153cd47';
const after = 'ab2af12dee6cb832142b831e0a8b27215e009d9aac255d74c257f93377d9c01a';
const source = fs.readFileSync(selectorPath, 'utf8');
const sha = value => createHash('sha256').update(value).digest('hex');
assert.equal(sha(source),oldHash);
const edits = [
  ["const shaPattern = /^[a-f0-9]{64}$/;",`const stationPhotoRaBoostSha256 = '${after}';\nconst shaPattern = /^[a-f0-9]{64}$/;`],
  ['const hasStationPhoto = profiles?.schema === 13;', 'const hasStationPhotoRaBoost = profiles?.schema === 14;\n  const hasStationPhoto = hasStationPhotoRaBoost || profiles?.schema === 13;'],
  ["  if (hasStationPhoto) keys.push('stationPhotoSha256', 'stationPhotoEnvSha256');", "  if (hasStationPhoto) keys.push('stationPhotoSha256', 'stationPhotoEnvSha256');\n  if (hasStationPhotoRaBoost) keys.push('stationPhotoRaBoostSha256');"],
  ['  for (const [index, filename] of retainedEnvFiles.entries()) {', `  if (hasStationPhotoRaBoost && (profiles.stationPhotoRaBoostSha256 !== stationPhotoRaBoostSha256 ||\n    Object.entries(profiles).some(([key, value]) => key !== 'stationPhotoRaBoostSha256' && value === stationPhotoRaBoostSha256))) {\n    refuse('PROFILES_INVALID');\n  }\n  for (const [index, filename] of retainedEnvFiles.entries()) {`],
  ['if (hasStationPhoto && digest === profiles.stationPhotoSha256) {', `if (hasStationPhoto && (digest === profiles.stationPhotoSha256\n    || (hasStationPhotoRaBoost && digest === profiles.stationPhotoRaBoostSha256))) {`],
];
let candidate = source;
for (const [old, next] of edits) {
  assert.equal(candidate.split(old).length, 2, 'Selector anchor drift');
  candidate = candidate.replace(old, next);
}
let restored = candidate;
for (const [old, next] of [...edits].reverse()) {
  assert.equal(restored.split(next).length, 2, 'Selector inverse anchor drift');
  restored = restored.replace(next, old);
}
assert.equal(restored, source);
new Function('require', 'process', candidate);
const oldProfilesBytes = fs.readFileSync(profilesPath);
assert.equal(sha(oldProfilesBytes), '16916e36baed88eb71fa0ef583dfbce67552fb67c145ea7bd560a5c293df02b9');
const oldProfiles = JSON.parse(oldProfilesBytes);
assert.equal(oldProfiles.schema, 13);
assert.equal(oldProfiles.stationPhotoSha256, before);
const profiles = { ...oldProfiles, schema: 14, stationPhotoRaBoostSha256: after };
const sourceGraph = fs.readFileSync(sourceFlowPath);
const candidateGraph = fs.readFileSync(candidateFlowPath);
assert.equal(sha(sourceGraph), before);
assert.equal(sha(candidateGraph), after);

// Exercise the actual selector against exact reviewed bytes without exposing
// live credentials or executing any Node-RED nodes.
const retainedFixtures = [Buffer.from('FIXTURE_ONE=1\n'), Buffer.from('FIXTURE_TWO=2\n')];
const marker = '\ntry {\n  if (process.getuid';
assert.equal(candidate.split(marker).length, 2);
const logic = candidate.slice(0, candidate.indexOf(marker));
const require = createRequire(import.meta.url);
const testSelect = (manifest, bytes, { badRetained = false } = {}) => {
  const value = { ...manifest, retainedEnvSha256: retainedFixtures.map(sha) };
  const fixture = {
    manifest: Buffer.from(JSON.stringify(value)), bytes, calls: [],
    retained: badRetained ? [Buffer.from('DIFFERENT=1'), retainedFixtures[1]] : retainedFixtures,
  };
  const selected = vm.runInNewContext(`${logic}
    readProtected = filename => {
      if (filename === graph) return fixture.bytes;
      if (filename === path.join(directory, 'profiles.json')) return fixture.manifest;
      const index = retainedEnvFiles.indexOf(filename);
      if (index >= 0) return fixture.retained[index];
      throw Error('UNEXPECTED_READ');
    };
    verifyPilotEnv = digest => fixture.calls.push(digest);
    verifyStationPhotoEnv = digest => fixture.calls.push(digest);
    select();`, { fixture, require }, { timeout: 1500 });
  assert.equal(selected, 'station-photo');
  assert.deepEqual(fixture.calls, [manifest.pilotEnvSha256, manifest.stationPhotoEnvSha256]);
};
for (const manifest of [oldProfiles, profiles]) testSelect(manifest, sourceGraph);
testSelect(profiles, candidateGraph);
assert.throws(() => testSelect(oldProfiles, candidateGraph), /UNREVIEWED_GRAPH_SHA/);
assert.throws(() => testSelect(profiles, Buffer.concat([candidateGraph, Buffer.from(' ')])), /UNREVIEWED_GRAPH_SHA/);
assert.throws(() => testSelect({ ...profiles, stationPhotoRaBoostSha256: before }, candidateGraph), /PROFILES_INVALID/);
assert.throws(() => testSelect({ ...profiles, sourceSha256: after }, candidateGraph), /PROFILES_INVALID/);
assert.throws(() => testSelect(profiles, candidateGraph, { badRetained: true }), /RETAINED_ENV_HASH_MISMATCH/);

fs.mkdirSync(output, { mode: 0o700 });
const profileBytes = `${JSON.stringify(profiles, null, 2)}\n`;
fs.writeFileSync(path.join(output, 'select-profile.cjs'), candidate, { mode: 0o600, flag: 'wx' });
fs.writeFileSync(path.join(output, 'profiles.json'), profileBytes, { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify({ beforeSelector: oldHash, afterSelector: sha(candidate),
  beforeProfiles: sha(oldProfilesBytes), afterProfiles: sha(profileBytes), beforeGraph: before, afterGraph: after,
  mode: 'station-photo', casesPassed: 8 }));
