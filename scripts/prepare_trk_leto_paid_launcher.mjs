// Offline only. Preserve every prior admission, profile and environment validation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const source = '1edab92da1d98dadc391b4c23e466538f29b41342cf3955e00d9da0990c89291';
const target = '8887030d3cc477e919647933ecdf196387bafd1262efdd6c8bc1a56e24e945c1';
export function prepareSelector(selector, before, candidate) {
  assert.equal(sha(selector), '76ff3f3d22e2317c22ebc85578f6f8256452d82736fc5971dc65d918af989697');
  assert.equal(sha(before), source);
  assert.equal(sha(candidate), target);
  const old = 'digest === "' + source + '"';
  const text = selector.toString('utf8');
  assert.equal(text.split(old).length, 2);
  assert(!text.includes(target));
  const result = text.replace(old, old + ' || digest === "' + target + '"');
  assert.equal(sha(result), '3fb0cd384fb932cc4203de6a77f1ae92ca3c90de89d62525734c9409e236a2ac');
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [selector, before, candidate, out] = process.argv.slice(2);
  const result = prepareSelector(...[selector, before, candidate].map(file => fs.readFileSync(file)));
  fs.writeFileSync(out, result, { flag: 'wx', mode: 0o600 });
  console.log(sha(result));
}
