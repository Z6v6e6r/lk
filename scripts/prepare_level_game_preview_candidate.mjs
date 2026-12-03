import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { levelGameAnchorSecuritySource } from './lib/levelGameBookingSources.mjs';

export const LEVEL_GAME_PREVIEW_ROUTE = '/lk/games/:gameId/level-eligibility';
const prefix = 'lk_level_game_preview_v1_';
const id = name => prefix + name;
const router = levelGameAnchorSecuritySource() + '\n' +
  readFileSync(new URL('./nodered_level_game_nodes/preview.js', import.meta.url), 'utf8');

export function composeLevelGamePreviewCandidate(flow, expected) {
  const digest = createHash('sha256').update(JSON.stringify(flow)).digest('hex');
  if (digest !== expected.graphSha256 || new Set(flow.map(node => node.id)).size !== flow.length
    || flow.some(node => node.id.startsWith(prefix) || node.url === LEVEL_GAME_PREVIEW_ROUTE)) {
    throw new Error('LEVEL game preview graph drift or route conflict');
  }
  const source = (nodeId, collection) => {
    const node = flow.find(item => item.id === nodeId);
    if (node?.type !== 'mongodb4' || node.mode !== 'collection' || node.collection !== collection
      || node.operation !== 'find' || node.d === true || node.disabled === true
      || !flow.some(item => item.id === node.clientNode && item.type === 'mongodb4-client')) {
      throw new Error('LEVEL game preview requires the canonical ' + collection + ' reader');
    }
    return node;
  };
  const games = source(expected.gameFindId, 'lk_games');
  const operations = source(expected.operationFindId, 'lk_subscription_daily_booking_ops');
  const tab = id('tab');
  const find = (name, owner) => ({
    id: id(name), type: 'mongodb4', z: tab, name: 'LEVEL preview ' + name, mode: 'collection',
    collection: owner.collection, clientNode: owner.clientNode, operation: 'find',
    output: 'toArray', maxTimeMS: '2000', handleDocId: false, wires: [[id('router')]],
  });
  new Function('msg', 'env', 'previewCrypto', router);
  return flow.concat([
    { id: tab, type: 'tab', label: 'LK LEVEL game preview', disabled: false },
    { id: id('get'), type: 'http in', z: tab, name: 'LEVEL game preview', url: LEVEL_GAME_PREVIEW_ROUTE,
      method: 'get', upload: false, swaggerDoc: '', wires: [[id('router')]] },
    { id: id('router'), type: 'function', z: tab, name: 'Authorize and evaluate LEVEL game preview', func: router,
      libs: [{ var: 'previewCrypto', module: 'crypto' }], outputs: 4,
      wires: [[id('http')], [id('game')], [id('anchor')], [id('response')]] },
    { id: id('http'), type: 'http request', z: tab, name: 'LEVEL preview profile / evaluator',
      method: 'use', ret: 'obj', paytoqs: 'ignore', url: '', requestTimeout: '4000', senderr: true,
      persist: false, authType: '', proxy: id('direct'), insecureHTTPParser: false, wires: [[id('router')]] },
    { id: id('direct'), type: 'http proxy', z: tab, name: 'Direct LEVEL preview transport',
      url: 'http://127.0.0.1:1', noproxy: ['127.0.0.1', 'api.vivacrm.ru'] },
    find('game', games), find('anchor', operations),
    { id: id('catch'), type: 'catch', z: tab, name: 'LEVEL preview transport errors',
      scope: [id('http'), id('game'), id('anchor')], uncaught: false, wires: [[id('router')]] },
    { id: id('response'), type: 'http response', z: tab, name: 'LEVEL preview response', statusCode: '', headers: {}, wires: [] },
  ]);
}
