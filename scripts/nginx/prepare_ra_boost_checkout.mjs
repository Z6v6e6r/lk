import crypto from 'node:crypto';
import fs from 'node:fs';

const STATIC_LK_MARKER = '    location ^~ /lk/ {\n        alias /var/www/html/lk/;';
const ROUTE_PATTERN = /location\s*=\s*\/lk\/subscriptions\/ra-boost\/(?:purchase|status)\s*\{/g;
export const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

export function raBoostLocation() {
  const fragment = fs.readFileSync(new URL('./lk-subscription-ra-boost-location.conf', import.meta.url), 'utf8');
  if (!fragment.endsWith('\n')) throw new Error('RA Boost nginx fragment must end with a newline');
  return fragment;
}

export function raBoostGuard() {
  return fs.readFileSync(new URL('./lk-subscription-ra-boost-guard.conf', import.meta.url), 'utf8');
}

/** Insert two exact locations ahead of the static ^~ /lk/ prefix. */
export function buildRaBoostNginxCandidate(source, expectedSourceSha) {
  const sourceSha = sha256(source);
  if (sourceSha !== expectedSourceSha) throw new Error(`Nginx source SHA mismatch: expected ${expectedSourceSha}, got ${sourceSha}`);
  const fragment = raBoostLocation();
  const routes = [...source.matchAll(ROUTE_PATTERN)];
  if (routes.length > 0) {
    if (routes.length === 2 && source.includes(fragment)) {
      return { candidate: source, changed: false, sourceSha, candidateSha: sourceSha };
    }
    throw new Error('An unmanaged RA Boost nginx location already exists');
  }
  const markerIndex = source.indexOf(STATIC_LK_MARKER);
  if (markerIndex < 0 || source.indexOf(STATIC_LK_MARKER, markerIndex + 1) >= 0) {
    throw new Error('Static /lk/ nginx marker must exist exactly once');
  }
  const candidate = `${source.slice(0, markerIndex)}${fragment}\n${source.slice(markerIndex)}`;
  if ([...candidate.matchAll(ROUTE_PATTERN)].length !== 2) throw new Error('Candidate must contain both managed locations');
  return { candidate, changed: true, sourceSha, candidateSha: sha256(candidate) };
}
