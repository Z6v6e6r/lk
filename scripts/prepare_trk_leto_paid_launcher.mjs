// Offline only. Preserve every prior admission, profile and environment validation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const source = 'ba521aefea2ff1600e9907dfbbb91ba0744fe0a276cf2d76c80c50dcb9055123';
const target = 'a06671af40d6ac7ef44e6d4d01b584228096ffe12c9392c4693bddb97cdee120';
export function prepareSelector(selector, before, candidate) {
  assert.equal(sha(selector), '513ab17670f565fce3e7157ae1a8e9d529ac45d204b77c512a1c1fc2230220e5');
  assert.equal(sha(before), source);
  assert.equal(sha(candidate), target);
  const old = 'digest === "' + source + '"';
  const text = selector.toString('utf8');
  assert.equal(text.split(old).length, 2);
  assert(!text.includes(target));
  const result = text.replace(old, old + ' || digest === "' + target + '"');
  assert.equal(sha(result), '50b6f80548321fe51ed81bd770a70ef873d5fa968c16345c074f51733207b391');
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [selector, before, candidate, out] = process.argv.slice(2);
  const result = prepareSelector(...[selector, before, candidate].map(file => fs.readFileSync(file)));
  fs.writeFileSync(out, result, { flag: 'wx', mode: 0o600 });
  console.log(sha(result));
}
