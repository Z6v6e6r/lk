// Offline only. Preserve every prior admission, profile and environment validation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const source = '020008fe0cbe9e6b9c6449c0ea89fbf817f3ee784b4b98322a26a71db3b773b0';
const target = '1edab92da1d98dadc391b4c23e466538f29b41342cf3955e00d9da0990c89291';
export function prepareSelector(selector, before, candidate) {
  assert.equal(sha(selector), '700755bca619d644ebdad598f52e8d750ef17d5b29deb5fb790df9fe16f53664');
  assert.equal(sha(before), source);
  assert.equal(sha(candidate), target);
  const old = 'digest === "' + source + '"';
  const text = selector.toString('utf8');
  assert.equal(text.split(old).length, 2);
  assert(!text.includes(target));
  const result = text.replace(old, old + ' || digest === "' + target + '"');
  assert.equal(sha(result), '76ff3f3d22e2317c22ebc85578f6f8256452d82736fc5971dc65d918af989697');
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [selector, before, candidate, out] = process.argv.slice(2);
  const result = prepareSelector(...[selector, before, candidate].map(file => fs.readFileSync(file)));
  fs.writeFileSync(out, result, { flag: 'wx', mode: 0o600 });
  console.log(sha(result));
}
