// Offline only. Preserve every prior admission, profile and environment validation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const source = '894ba638cfd98492912273ec252a0a41cc0f6d02315a4bd2a8b97467f29bf81b';
const target = '8f7b71c42198379f91d0cf1fa66eb2e2c4f182eb6fcece63ec9deb95e5cc7021';
export function prepareSelector(selector, before, candidate) {
  assert.equal(sha(selector), '1d8c52b714b9e1ef1c40453ad47d36257adce7b8894bf84c8ca9c3e7604d8c5a');
  assert.equal(sha(before), source);
  assert.equal(sha(candidate), target);
  const old = 'digest === "' + source + '"';
  const text = selector.toString('utf8');
  assert.equal(text.split(old).length, 2);
  assert(!text.includes(target));
  const result = text.replace(old, old + ' || digest === "' + target + '"');
  assert.equal(sha(result), '05f385597731ad64854f6aadcb63a366e8e58d3be2691d23fe1127d5ba8bce4c');
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [selector, before, candidate, out] = process.argv.slice(2);
  const result = prepareSelector(...[selector, before, candidate].map(file => fs.readFileSync(file)));
  fs.writeFileSync(out, result, { flag: 'wx', mode: 0o600 });
  console.log(sha(result));
}
