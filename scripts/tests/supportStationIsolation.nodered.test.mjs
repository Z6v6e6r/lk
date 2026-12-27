import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = name => readFileSync(new URL(`../nodered_support_nodes/fn_support_${name}.js`, import.meta.url), 'utf8');
const run = (name, msg) => runInNewContext(`(function(){${source(name)}})()`, { msg });

test('legacy list and event lookup skip station-scoped CUP dialogs', () => {
  const [list] = run('dialog_list_prepare', {req:{query:{phone:'79990000001',channel:'WEB'}}});
  assert.equal(list.payload.dialogScope.$ne, 'STATION');
  const resolve = source('event_resolve_client');
  const query = runInNewContext(`(function(){const clientId = 'c'; ${resolve.slice(resolve.indexOf('const dialogQuery ='), resolve.indexOf('if (event.stationId && event.stationId !== "UNASSIGNED")', resolve.indexOf('const dialogQuery =')))}return dialogQuery;})()`);
  assert.equal(query.dialogScope.$ne, 'STATION');
  const pick = source('event_resolve_dialog');
  const rows = [{id:'lk2-test', stationId:'A', dialogScope:'STATION', updatedTs:100},
    {id:'legacy', stationId:'A', updatedTs:1}];
  const choose = () => runInNewContext(`(function(){${pick.slice(0,pick.indexOf('function mergeChannelTargets'))}return pickDialog(rows,{stationId:'A'});})()`,{rows});
  assert.equal(choose().id, 'legacy');
  rows.pop();
  assert.equal(choose(), null);
});

test('direct LK2 history and reply IDs never reach legacy storage', () => {
  for (const name of ['dialog_messages_prepare', 'dialog_reply_prepare']) {
    const make = dialogId => ({req:{params:{dialogId}},payload:{text:'reply'}});
    const [query, response] = run(name, make('lk2-synthetic'));
    assert.equal(query, null);
    assert.equal(response.statusCode, 404);
    const [legacy] = run(name, make('legacy'));
    assert.ok(legacy);
    if (name === 'dialog_reply_prepare') assert.equal(legacy.payload.dialogScope.$ne, 'STATION');
    else assert.equal(legacy.payload[0].dialogId, 'legacy');
  }
});

import { isolateStationDialogs } from '../nodered_station_dialog_isolation.mjs';

test('approved function revisions only, preserve wiring, reject missing, duplicate and drifted nodes', () => {
  const nodes = [
    ['dialog_list_fn_prepare', 'dialog_list_prepare'],
    ['dialog_messages_fn_prepare', 'dialog_messages_prepare'],
    ['reply_fn_prepare', 'dialog_reply_prepare'],
    ['event_fn_resolve_client', 'event_resolve_client'],
    ['event_fn_resolve_dialog', 'event_resolve_dialog']
  ].map(([id, name]) => ({ id: 'support_' + id + '_001', type: 'function', func: source(name), wires: [['x']] }));
  nodes.push({id:'x', type:'debug'});
  const baseline = nodes.map(node => !node.func ? node : { ...node, func: node.func
    .replace(/ {2}dialogScope: \{ \$ne: "STATION" \},\n/, '')
    .replace(' && item.dialogScope !== "STATION"', '')
    .replace(/\/\/ LK2 uses[^]*?\n\}\n/, '') });
  assert.deepEqual(isolateStationDialogs(baseline), nodes);
  assert.deepEqual(isolateStationDialogs(nodes), nodes);
  assert.throws(() => isolateStationDialogs(nodes.slice(1)), /Missing/);
  assert.throws(() => isolateStationDialogs([...nodes, nodes[1]]), /ambiguous/);
  baseline[2].func += ' ';
  assert.throws(() => isolateStationDialogs(baseline), /Unreviewed/);
});
