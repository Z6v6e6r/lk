#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const PRODUCT = 'aa5f492e-17d1-4f02-be28-16dad1660f84';

/** Verify the exact final graph before publishing its SHA to the launcher and worker. */
export function readFinalGraph(graphPath, previousGraphPath, { gatewayPath, previousGatewayPath } = {}) {
  const bytes = fs.readFileSync(graphPath);
  const previousBytes = fs.readFileSync(previousGraphPath);
  const graphSha256 = sha256(bytes);
  const previousGraphSha256 = sha256(previousBytes);
  if (graphSha256 === previousGraphSha256) throw new Error('FINAL_GRAPH_NOT_DISTINCT');
  let flow;
  try { flow = JSON.parse(bytes); } catch { throw new Error('FINAL_GRAPH_NOT_JSON'); }
  if (!Array.isArray(flow) || !flow.length) throw new Error('FINAL_GRAPH_NOT_ARRAY');
  const ids = new Set(flow.map(node => node?.id));
  if (ids.size !== flow.length || [...ids].some(id => typeof id !== 'string' || !id)) throw new Error('FINAL_GRAPH_DUPLICATE_OR_MISSING_ID');
  const tabs = flow.filter(node => node?.type === 'tab' && node.disabled !== true);
  if (!tabs.length) throw new Error('FINAL_GRAPH_NO_ACTIVE_TAB');
  const routes = flow.filter(node => node?.type === 'http in' && typeof node.url === 'string'
    && node.url.startsWith('/lk/subscriptions/ra-boost/'));
  const purchase = routes.filter(node => node.url === '/lk/subscriptions/ra-boost/purchase' && node.method === 'post');
  const status = routes.filter(node => node.url === '/lk/subscriptions/ra-boost/status' && node.method === 'post');
  if (purchase.length !== 1 || status.length !== 1) throw new Error('FINAL_GRAPH_RA_BOOST_ROUTES_INVALID');
  const productNodes = flow.filter(node => JSON.stringify(node).includes(PRODUCT));
  if (!productNodes.length) throw new Error('FINAL_GRAPH_PRODUCT_MAPPING_MISSING');
  const checkoutCollections = flow.filter(node => JSON.stringify(node).includes('lk_ra_boost_checkout_ops'));
  if (!checkoutCollections.length) throw new Error('FINAL_GRAPH_CHECKOUT_STORE_MISSING');
  const anchor = flow.filter(node => node?.id === 'lk_subscription_booking_find_20260804');
  if (!anchor.length) throw new Error('FINAL_GRAPH_BOOKING_ANCHOR_MISSING');
  const nodesByUrl = Object.fromEntries(routes.map(node => [node.url, node.id]));
  const gatewaySha256 = gatewayPath ? sha256(fs.readFileSync(gatewayPath)) : null;
  const previousGatewaySha256 = previousGatewayPath ? sha256(fs.readFileSync(previousGatewayPath)) : null;
  const hasParityRule = productNodes.some(node => typeof node.initialize === 'string' && node.initialize.includes(PRODUCT));
  return {
    ok: true,
    final: { graphSha256, nodeCount: flow.length, activeTabs: tabs.length, routes: nodesByUrl },
    rollback: { graphSha256: previousGraphSha256, gatewaySha256: previousGatewaySha256 },
    bindings: {
      launcher: { schema: 14, stationPhotoRaBoostSha256: graphSha256, rollbackStationPhotoSha256: previousGraphSha256 },
      cancellationWorker: { LK1_UNPAID_FLOW_SHA256: graphSha256, LK1_UNPAID_GATEWAY_SHA256: gatewaySha256,
        rollbackFlowSha256: previousGraphSha256, rollbackGatewaySha256: previousGatewaySha256 },
    },
    warnings: [
      ...(hasParityRule ? [] : ['RA_BOOST_PLAN_RULE_NOT_FOUND_IN_INITIALIZER']),
      ...(gatewaySha256 ? [] : ['CANCELLATION_GATEWAY_NOT_SUPPLIED']),
      ...(previousGatewaySha256 ? [] : ['ROLLBACK_GATEWAY_NOT_SUPPLIED']),
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [finalGraph, previousGraph, gatewayPath, previousGatewayPath, ...extra] = process.argv.slice(2);
  if (!finalGraph || !previousGraph || extra.length) {
    console.error('Usage: node scripts/ra_boost/finalize_graph.mjs FINAL.flow.json PREVIOUS.flow.json [GATEWAY.js PREVIOUS_GATEWAY.js]');
    process.exitCode = 2;
  } else {
    try {
      const result = readFinalGraph(path.resolve(finalGraph), path.resolve(previousGraph), {
        gatewayPath: gatewayPath ? path.resolve(gatewayPath) : undefined,
        previousGatewayPath: previousGatewayPath ? path.resolve(previousGatewayPath) : undefined,
      });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
