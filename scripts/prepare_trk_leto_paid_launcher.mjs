// Offline only. Preserve every prior admission, profile and environment validation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const source = '01ca1137827359d698fbff59d5db9d57c44b93fdd3982a9ac8f39793c671bf81';
const target = '894ba638cfd98492912273ec252a0a41cc0f6d02315a4bd2a8b97467f29bf81b';
export function prepareSelector(selector, before, candidate) {
  assert.equal(sha(selector), '252b28dfe16145e4a6070f26ca080d5d844013c4fed0547ae4748013de3d73fd');
  assert.equal(sha(before), source);
  assert.equal(sha(candidate), target);
  const old = 'digest === "' + source + '"';
  const text = selector.toString('utf8');
  assert.equal(text.split(old).length, 2);
  assert(!text.includes(target));
  const result = text.replace(old, old + ' || digest === "' + target + '"');
  assert.equal(sha(result), '1d8c52b714b9e1ef1c40453ad47d36257adce7b8894bf84c8ca9c3e7604d8c5a');
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [selector, before, candidate, out] = process.argv.slice(2);
  const result = prepareSelector(...[selector, before, candidate].map(file => fs.readFileSync(file)));
  fs.writeFileSync(out, result, { flag: 'wx', mode: 0o600 });
  console.log(sha(result));
}
