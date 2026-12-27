import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const read = file => readFileSync(new URL('./nodered_analytics_nodes/' + file, import.meta.url), 'utf8');
export function analyticsFunctions() {
  const shared = name => readFileSync(new URL('../src/utils/' + name + '.mjs', import.meta.url), 'utf8')
    .replace(/^export \{ customerStep \} from .*$/m, '').replace(/^export /gm, '');
  return {
    prepare: read('prepare.js')
      .replace('/* DIAGNOSTIC_CORE */', () => shared('errorDiagnosticsCore'))
      .replace('/* CUSTOMER_STEPS */', () => shared('customerSteps')),
    ack: read('ack.js'),
  };
}

export function composeAnalyticsRelease(liveBytes) {
  if (createHash('sha256').update(liveBytes).digest('hex') !== '890d501a633dec16a2c50c51674301e141eec9b4a126841fb0abb8f1ba464f4e') {
    throw Error('Unexpected live graph');
  }
  const graph = JSON.parse(liveBytes);
  const get = id => graph.find(n => n.id === id);
  const route = get('17cd943f9a72e572'), gate = get('diag_ingest_17cd943f9a72e572');
  const db = get('bbae8103e401a034'), response = get('18b77aadbd8d16a4');
  if (route.url !== '/lk/analytics/events' || db.collection !== 'events' || db.operation !== 'insertOne' ||
      !gate.func.startsWith('// SPLIT_LEAVE_COLLECTOR_V1') || graph.some(n => n.url === '/lk/analytics/event')) throw Error('Unexpected collector');
  const functions = analyticsFunctions();
  const legacy = { ...route, id: 'lk_analytics_legacy_v1', name: 'Analytics compatibility', url: '/lk/analytics/event', y: 280 };
  const ack = { ...gate, id: 'lk_analytics_ack_v1', name: 'Analytics write receipt', func: functions.ack,
    x: 790, y: 300, outputs: 1, wires: [[response.id]] };
  const failure = { id: 'lk_analytics_catch_v1', type: 'catch', z: route.z, name: 'Analytics write failure',
    scope: [gate.id, db.id], uncaught: false, x: 560, y: 420, wires: [[ack.id]] };
  gate.func = functions.prepare;
  gate.libs = [{ var: 'nodeCrypto', module: 'crypto' }];
  gate.wires = [[response.id], [db.id]];
  db.operation = 'updateOne';
  db.wires = [[ack.id]];
  const additions = [legacy, ack, failure];
  graph.push(...additions);
  const candidateBytes = Buffer.from(JSON.stringify(graph, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'analytics-delivery',
    allowedChanges: [{ id: gate.id, fields: ['func', 'libs', 'wires'] }, { id: db.id, fields: ['operation', 'wires'] }],
    allowedAdditionIds: additions.map(n => n.id) });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });
  return { candidateBytes, contract };
}
