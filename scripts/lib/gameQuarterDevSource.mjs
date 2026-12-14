import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import {
  buildDevCandidate, LK1_SUBSCRIPTION_RUNTIME_ENVIRONMENT_BINDINGS,
} from '../prepare_lk1_subscription_dev_candidate.mjs';

// Source adapter for the isolated DEV graph. The original, hash-pinned publisher
// and its deployment allowlist must not be changed by game admission work.
export function buildGameQuarterDevCandidate(sourceText, binding, trusted = LK1_SUBSCRIPTION_RUNTIME_ENVIRONMENT_BINDINGS) {
  return buildDevCandidate(sourceText, binding, gameQuarterDevSource(trusted), trusted);
}

function gameQuarterDevSource(bindings) {
  const base = bindings.DEV_ENDPOINTS?.serv2Base;
  if (base !== 'https://127.0.0.1:3038/serv2') throw Error('Expected the isolated SERV2 fixture');
  return (file, encoding) => {
    const source = readFileSync(file, encoding);
    const name = basename(file);
    if (!['fn_subscription_booking_router.js', 'fn_split_router.js'].includes(name)) return source;
    const origin = name === 'fn_split_router.js'
      ? 'const origin = readEnv("LK_GAME_RATINGS_ORIGIN");'
      : 'const origin = typeof env === "undefined" ? null : env.get("LK_GAME_RATINGS_ORIGIN");';
    const allowed = '["https://padlhub.su/seliger", "https://lk-reserve.89-108-64-209.sslip.io/seliger"]';
    for (const marker of [origin, allowed, '/lk/games/ratings/me']) {
      if (source.split(marker).length !== 2) throw Error('Quarter admission DEV binding drift');
    }
    const bound = source
      .replace(origin, `const origin = ${JSON.stringify(base)};`)
      .replace(allowed, JSON.stringify([base]));
    if (bound.includes('LK_GAME_RATINGS_ORIGIN')) throw Error('Quarter admission DEV override');
    return bound;
  };
}
