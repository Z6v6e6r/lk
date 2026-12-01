import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { residencyTournamentScope } from './lib/residencyBookingContext.mjs';
import { residencyReplace } from './lib/residencyBookingSources.mjs';
import { assertHubOutputPath } from './patch_live_lk1_hub.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
export const residencyScopeGraphPreimage = '248d1800a4926867c8fe885f98d0d3d5c7c8921e652afff785377136607429d7';
const consumers = new Map([
  ['lk_subscription_booking_router_20260804', 'f376e2e1dd87668f414fa8754ba02a84e9dbf6628f3a6d2621fb44dc2f10ea7b'],
  ['lk_subscription_managed_policy_20260820', '1a0b7625b36289dc07773df5c8810f8fd460af4c59f1c497e6d13f28fb357cbc'],
  ['lk_subscription_price_preview_20260908_router', '8d9c8ebe2157f6fa5351794dec9c59c7924ec1803c9c89e375f5b9b932cbefc5'],
  ['lk_subscription_price_preview_20260908_evaluate', '7d0b1eb2f30cd62e65a191a31a1be162098c6ba4d7f330ac8802ad1c2ad527f9'],
  ['6cffa6278ef875e4', 'a851c94742d7282a83b175ca4e1518589297b82d56445ba74143325a7ec0eaee'],
  ['34e66e06d53503bb', '869d7d8e630884fb14b9371f6754591ff13c5939ae624020338d0993fe2bb617'],
]);

const tournament = "    const tournament=rules.find(r=>r.category==='TOURNAMENT');\n";
const fprOnly = "    if (p.policyVersion===3 && (!tournament || !same(tournament.externalEventTypeIds,residencyFprEventTypes))) fail();\n";
const scopeGuard = "    if ((p.policyVersion===3 && !tournament)\n"
  + "      || (tournament && !residencyTournamentScope(tournament.externalEventTypeIds,p.policyVersion,\n"
  + "        instant(p.effectiveAt),instant(value.purchasedAt)))) fail();\n";

export function patchResidencyTournamentScope(source, hadFprOnlyGuard) {
  const declaration = 'function validateResidencyBookingContext(';
  const withPredicate = residencyReplace(source, declaration,
    residencyTournamentScope.toString() + '\n\n' + declaration);
  const oldGuard = hadFprOnlyGuard ? fprOnly : '';
  const result = residencyReplace(withPredicate, tournament + oldGuard, tournament + scopeGuard);
  new Function('msg', 'node', 'global', 'env', result);
  return result;
}

export function composeR3ResidencyTournamentScope(bytes) {
  assert.equal(hash(bytes), residencyScopeGraphPreimage, 'R3 E1 private graph preimage drift');
  const graph = JSON.parse(bytes);
  assert.ok(Array.isArray(graph) && new Set(graph.map(node => node.id)).size === graph.length);
  const changes = [];
  const candidate = graph.map(node => {
    if (!consumers.has(node.id)) {
      assert.ok(!node.func?.includes('function validateResidencyBookingContext('),
        'Unreviewed embedded residency consumer: ' + node.id);
      return node;
    }
    const previousSha256 = consumers.get(node.id);
    assert.equal(node.type, 'function');
    assert.equal(hash(node.func), previousSha256, 'R3 E1 consumer drift: ' + node.id);
    const func = patchResidencyTournamentScope(node.func, node.func.includes(fprOnly));
    changes.push({ id: node.id, previousSha256, sha256: hash(func) });
    return { ...node, func };
  });
  assert.equal(changes.length, consumers.size);
  const result = JSON.stringify(candidate, null, 2) + '\n';
  return { result, changes, sha256: hash(result), nodeCount: candidate.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2);
  assert.ok(input && output, 'Pass the exact private R3 graph and a new private output path');
  const privateOutput = assertHubOutputPath(output);
  const { result, ...evidence } = composeR3ResidencyTournamentScope(readFileSync(input));
  writeFileSync(privateOutput, result, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ kind: 'R3_RESIDENCY_TOURNAMENT_SCOPE_REHEARSAL', installable: false, ...evidence }, null, 2));
}
