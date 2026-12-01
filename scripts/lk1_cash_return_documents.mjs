import { createHash } from 'node:crypto';

const origins = new Set(['https://padlhub.ru', 'https://padlhub.su']);
const sha256 = /^[a-f0-9]{64}$/;
const commitSha = /^[a-f0-9]{40}$/;
const generation = /^[a-f0-9]{32}$/;
const channels = { prod: ['bundle.js', 'games.js'], dev: ['bundle-dev.js', 'games-dev.js'] };
const digest = (algorithm, input, encoding) => createHash(algorithm).update(input).digest(encoding);

export const cashReturnHeaders = Object.freeze({
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
});

export function cashReturnEntry(url) {
  const path = url.pathname.replace(/\/$/, '');
  if (!['/lk_new', '/lk_dev', '/game_join'].includes(path) || !url.searchParams.has('phPaymentRef')) return null;
  const query = url.searchParams;
  if (path === '/game_join' && !query.getAll('splitJoin').includes('paid') && !query.has('splitCashJoinGame')) return null;
  const refs = query.getAll('phPaymentRef');
  const explicit = query.getAll('channel');
  const games = query.getAll('splitCashJoinGame');
  const invites = query.getAll('joinGame');
  if (refs.length !== 1 || !refs[0].trim() || explicit.length > 1 || query.getAll('splitJoin').length > 1
    || games.length > 1 || invites.length > 1 || (games[0] && invites[0] && games[0] !== invites[0])) return 'hold';
  const channel = explicit[0]?.trim().toLowerCase();
  if (channel) return Object.hasOwn(channels, channel) ? channel : 'hold';
  if (path === '/lk_dev') return 'dev';
  if (path === '/game_join') {
    for (const key of ['cabinetUrl', 'returnUrl']) {
      try {
        if (new URL(query.get(key) || '/', url.origin).pathname.includes('/lk_dev')) return 'dev';
      } catch {
        return 'hold';
      }
    }
  }
  return 'prod';
}

export function createCashReturnPair({ origin, assetCommit, graphDigest, files, allowLoopback = false }) {
  const checkedOrigin = new URL(origin);
  if (checkedOrigin.origin !== origin || (!origins.has(origin)
    && !(allowLoopback && checkedOrigin.protocol === 'http:' && checkedOrigin.hostname === '127.0.0.1'))) {
    throw new Error('Unapproved cash return origin');
  }
  if (!commitSha.test(assetCommit) || !sha256.test(graphDigest)) throw new Error('Missing exact cash return pair');
  const names = Object.values(channels).flat();
  const assets = Object.fromEntries(names.map(name => {
    const bytes = files[name];
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('Missing cash return asset: ' + name);
    return [name, { sha256: digest('sha256', bytes, 'hex'), integrity: 'sha384-' + digest('sha384', bytes, 'base64') }];
  }));
  const key = digest('sha256', JSON.stringify({ assetCommit, graphDigest, assets }), 'hex');
  return Object.freeze({ origin, assetCommit, graphDigest, key, assets });
}

const head = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<meta name="referrer" content="no-referrer"><title>Проверка оплаты участия</title>';
const hold = head + '<main><p role="status">Сверка оплаты приостановлена. Ссылка сохранена. Обновите страницу для проверки.</p></main>';

function pairIsOpen(pair, readback) {
  return Boolean(pair && readback?.status === 'OPEN'
    && typeof readback.generation === 'string' && generation.test(readback.generation)
    && readback.assetKey === pair.key && readback.activeGraphDigest === pair.graphDigest);
}

export function admitCashReturn(url, method, token, pair, readback) {
  const channel = /^\/lk\/cash-return\/(prod|dev)\/reconcile$/.exec(url.pathname)?.[1];
  if (method !== 'POST' || !channel || url.search || token?.key !== pair?.key || token?.generation !== readback?.generation
    || url.origin !== pair?.origin || !pairIsOpen(pair, readback)) return null;
  return channel;
}

// The ingress opts in to forwarding cash returns only after a same-generation
// readback of its active graph and an immutable asset publication.
export function renderCashReturnDocument(url, pair, readback, unmarkedCabinetKind) {
  const channel = cashReturnEntry(url);
  if (channel === null) return null;
  const unmarkedCabinet = url.pathname.replace(/\/$/, '') !== '/game_join'
    && !url.searchParams.has('splitCashJoinGame');
  if (channel !== 'hold' && unmarkedCabinet && unmarkedCabinetKind === 'OTHER') return null;
  if (channel === 'hold' || (unmarkedCabinet && unmarkedCabinetKind !== 'JOIN')
    || !pairIsOpen(pair, readback) || url.origin !== pair.origin) {
    return { html: hold, headers: cashReturnHeaders, track: 'hold' };
  }
  const assetBase = pair.origin + '/lk/cash-return-assets/' + pair.key;
  const [bundle, games] = channels[channel];
  const bootstrap = `window.__LK_RELEASE_VERSION__=${JSON.stringify(pair.assetCommit)};`
    + `window.__LK_ACTIVE_BASE_URL__=${JSON.stringify(assetBase)};window.__LK_BASE_URLS__=[window.__LK_ACTIVE_BASE_URL__];`
    + `window.__LK_CASH_RETURN_PIN__=Object.freeze(${JSON.stringify({
      key: pair.key, generation: readback.generation, channel, gamesIntegrity: pair.assets[games].integrity,
    })});`;
  const scriptHash = digest('sha256', bootstrap, 'base64');
  const scriptUrl = name => assetBase + '/' + name;
  const headers = {
    ...cashReturnHeaders,
    'Content-Security-Policy': `script-src 'sha256-${scriptHash}' '${pair.assets[bundle].integrity}' '${pair.assets[games].integrity}'; object-src 'none'; base-uri 'none'`,
  };
  const tag = name => `<script defer src="${scriptUrl(name)}?v=${pair.assetCommit}" integrity="${pair.assets[name].integrity}"></script>`;
  const html = head + `<div id="root"></div><script>${bootstrap}</script>` + tag(games) + tag(bundle);
  return { html, headers, track: channel };
}
