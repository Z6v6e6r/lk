import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

import { verifyWorkspace } from './verify_nodered_source_origin.mjs';

export const RA_BOOST_PURCHASE_PATH = '/lk/subscriptions/ra-boost/purchase';
const collection = 'lk_ra_boost_checkout_ops';
const ids = Object.fromEntries(['tab','purchase','preflight','options','router','http',
  'find','update','insert','catch','reply'].map(key => [key, 'lk1_rb05_checkout_' + key]));
const read = file => fs.readFileSync(new URL('./nodered_ra_boost_checkout_nodes/' + file, import.meta.url), 'utf8');

export function raBoostCheckoutSource() {
  return read('contract.js') + '\n' + read('purchase.js');
}

const optionsSource = `
const origin = msg.req?.headers?.origin;
const allowed = ['https://padlhub.ru', 'https://www.padlhub.ru'].includes(origin);
msg.statusCode = allowed ? 204 : 403;
msg.headers = { 'Cache-Control':'no-store', Vary:'Origin',
  ...(allowed ? { 'Access-Control-Allow-Origin':origin, 'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Access-Control-Allow-Headers':'Authorization, Content-Type' } : {}) };
msg.payload = '';
return msg;
`;

export function composeRaBoostCheckout(liveBytes, deploymentId) {
  const source = JSON.parse(Buffer.from(liveBytes).toString('utf8'));
  const reserved = new Set(Object.values(ids));
  if (!Array.isArray(source) || source.some(node => !node?.id || reserved.has(node.id) || reserved.has(node.z)
    || [node.wires, node.scope, node.links].some(refs => Array.isArray(refs) && refs.flat().some(id => reserved.has(id))))
    || new Set(source.map(node => node.id)).size !== source.length) throw Error('RA_BOOST_GRAPH_IDENTITY_INVALID');
  const overlaps = url => {
    const path = url.split(/[:*?()[\]{}+]/,1)[0].replace(/\/+$/, '');
    return path === RA_BOOST_PURCHASE_PATH || RA_BOOST_PURCHASE_PATH.startsWith(path + '/');
  };
  if (source.some(node => node.collection === collection
    || (node.type === 'http in' && typeof node.url === 'string' && overlaps(node.url)))) {
    throw Error('RA_BOOST_GRAPH_OVERLAP');
  }
  const store = source.find(node => node.id === 'lk_subscription_booking_find_20260804');
  if (store?.type !== 'mongodb4' || store.collection !== 'lk_subscription_daily_booking_ops'
    || store.operation !== 'find' || !source.some(node => node.id === store.clientNode && node.type === 'mongodb4-client')) {
    throw Error('RA_BOOST_STORE_ANCHOR_MISSING');
  }
  const node = (key,type,fields) => ({ id:ids[key],z:ids.tab,type,name:'LK1 RA Boost ' + key,...fields });
  const wires = (...targets) => targets.map(target => [ids[target]]);
  const mongo = (key,operation) => node(key,'mongodb4',{ clientNode:store.clientNode, mode:'collection', collection,
    operation, handleDocId:false, output:'toArray', maxTimeMS:'5000', wires:wires('router') });
  const func = raBoostCheckoutSource();
  new Function('msg','env','global','nodeCrypto','nodeUrl',func);
  const added = [
    { id:ids.tab,type:'tab',label:'LK1 RA Boost RB-05 checkout' },
    node('purchase','http in',{ method:'post',url:RA_BOOST_PURCHASE_PATH,upload:false,wires:wires('router') }),
    node('preflight','http in',{ method:'options',url:RA_BOOST_PURCHASE_PATH,upload:false,wires:wires('options') }),
    node('options','function',{ func:optionsSource,outputs:1,libs:[],wires:wires('reply') }),
    node('router','function',{ func,outputs:5,libs:[{var:'nodeCrypto',module:'crypto'},{var:'nodeUrl',module:'url'}],
      wires:wires('http','find','update','insert','reply') }),
    node('http','http request',{ method:'use',url:'',ret:'obj',paytoqs:'ignore',persist:false,authType:'',
      requestTimeout:'8000',insecureHTTPParser:false,senderr:true,followRedirects:false,wires:wires('router') }),
    mongo('find','find'), mongo('update','updateOne'), mongo('insert','insertOne'),
    node('catch','catch',{ scope:[ids.http,ids.find,ids.update,ids.insert],uncaught:false,wires:wires('router') }),
    node('reply','http response',{ headers:{},statusCode:'',wires:[] }),
  ];
  const candidate = [...source,...added];
  const candidateBytes = Buffer.from(JSON.stringify(candidate,null,2) + '\n');
  const contract = buildExactGraphContract({ liveBytes,candidateBytes,deploymentId,allowedChanges:[],
    allowedAdditionIds:added.map(entry => entry.id) });
  validateReviewedFlowContract({ liveBytes,candidateBytes,contract });
  return { candidate,candidateBytes,contract };
}

// The installed RB-05 graph already owns this route. Never add a second writer.
export function upgradeRaBoostCheckout(liveBytes, deploymentId) {
  const source = JSON.parse(liveBytes.toString('utf8'));
  const reserved = new Set(Object.values(ids));
  const prior = source.filter(node => reserved.has(node.id));
  const router = prior.find(node => node.id === ids.router);
  if (prior.length !== reserved.size || new Set(prior.map(node => node.id)).size !== reserved.size
    || createHash('sha256').update(router?.func ?? '').digest('hex') !==
      '64476d22edb30bbc10630e1d17dda2d8eaca5370938c040aaaf647223da65e14') {
    throw Error('RA_BOOST_PREIMAGE_DRIFT');
  }
  const rest = source.filter(node => !reserved.has(node.id));
  const expected = composeRaBoostCheckout(Buffer.from(JSON.stringify(rest)), deploymentId).candidate.slice(rest.length);
  const candidate = source.map(node => node.id === ids.router ? { ...node, func:raBoostCheckoutSource() } : node);
  if (!expected.every(node => isDeepStrictEqual(node,candidate.find(entry => entry.id === node.id)))) {
    throw Error('RA_BOOST_TOPOLOGY_DRIFT');
  }
  const candidateBytes = Buffer.from(JSON.stringify(candidate,null,2) + '\n');
  const contract = buildExactGraphContract({ liveBytes,candidateBytes,deploymentId,
    allowedChanges:[{ id:ids.router, fields:['func'] }], allowedAdditionIds:[] });
  validateReviewedFlowContract({ liveBytes,candidateBytes,contract });
  return { candidate,candidateBytes,contract };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [workspaceArg, output, deploymentId, mode, ...extra] = process.argv.slice(2);
  if (!workspaceArg || !output || !deploymentId || (mode !== undefined && mode !== '--upgrade') || extra.length) {
    throw Error('Usage: <verified live workspace> <new output directory> <reviewed deployment id> [--upgrade]');
  }
  const { workspace } = verifyWorkspace(workspaceArg);
  const liveBytes = fs.readFileSync(path.join(workspace, 'input/source.flow.json'));
  const compose = mode === '--upgrade' ? upgradeRaBoostCheckout : composeRaBoostCheckout;
  const { candidateBytes, contract } = compose(liveBytes, deploymentId);
  fs.mkdirSync(output, { mode:0o700 });
  fs.writeFileSync(path.join(output, 'flows.json'), candidateBytes, { mode:0o600, flag:'wx' });
  fs.writeFileSync(path.join(output, 'flow-contract.json'), JSON.stringify(contract,null,2) + '\n', { mode:0o600, flag:'wx' });
}
