import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const sha = value => createHash('sha256').update(value).digest('hex');
// Each changed function is pinned independently of the caller-supplied snapshot hash.
const replacements = [
  ['cup_level_authorize', 'dc4c632b64dd3cf6a53dbb4fa4d6b76aafa320cfd434f487af408d479ff46924', 'reference_nodes/player_level/authorize'],
  ['c831f19741603796', '77e7402f68d0a74d23013d2025d03fed3941ec6b613c3146d4c01e8bc6669c70', 'onboarding_nodes/fn_onboarding_level_validate'],
  ['14601d3a912ff692', '7de486a5a858e944e0efeddf2a1328d07d4958e0897d518254024bfa16384cab', 'onboarding_nodes/fn_onboarding_level_build_response'],
  ['bcff3bb938651dc9', '3341276084a9fe60650c6fc576d3304314f44be099d0cd1edd2cb4e59ce703ce', 'onboarding_nodes/fn_onboarding_level_build_updates'],
  ['c31e652a121e5b41', 'c3e6a3b546f0fc621c4bfdbc8a3fc1c55554bea3d2031c7a53bd6e6cba9b6358', 'onboarding_nodes/fn_onboarding_level_build_viva_put'],
  ['12cf2cf70d013992', '3d3d40ac123bb9c8cf642bc8ac670d0d76ae8cb24b1e28318281a86cf69e216d', 'games_nodes/fn_live_ratings_validate'],
  ['d37dbbad7863db2e', 'f47909344274c03466babad87fd048ea267aee736da835dc3f799f89dc6df83c', 'games_nodes/fn_live_ratings_build_request'],
  ['c94761527a2905c6', '040c4ff1ee5b8dc346333006dae50b327cc28a80b68b1bccfe98585ad2761c35', 'games_nodes/fn_live_ratings_parse'],
  ['c0c4832aef3073cf', 'b9046b30e65403912a61970ba925afa6e4ccd1290a9a7b8bd433bcb6efc03c4d', 'result_nodes/fn_result_viva_sync_outbox_prepare'],
  ['6f2bb14c4fbe8460', 'afa943ca997a6cb9ebcaa442d7e1f65d59c63f4e3283e91a410dcc3fd6f9e6e6', 'result_nodes/fn_result_viva_sync_request_prepare'],
  ['07fb4d7dba64245c', 'ebd65501dbcea3616da846d8744ab323e806909b8c6203cce2fd01efa52993da', 'result_nodes/fn_result_viva_sync_handle_response'],
  ['da65e8f99be1ff1a', '163bea95a4ccee198eaa641d33098ae3403a0df4c7417d2be3d964d58acf7a73', 'result_nodes/fn_result_viva_sync_finalize_batch'],
  ['lk_subscription_booking_router_20260804', '1b034292cfd0a2b737e0930f87864a03b3a78d93fe5a1fba32110a971d3ced1b', null],
  ['fpr_start_level_readback_prepare_001', '440d454f4843ed29296717f19edf6e9240bf5becf92c42921c5d58eb86084909', 'onboarding_nodes/fn_tournament_level_readback_prepare'],
  ['fpr_start_level_readback_authorize_001', '3af4c42af775854acf51329f587ec5f320bde4f45edc9034aeb5be3ac9fdb66e', 'onboarding_nodes/fn_tournament_level_readback_authorize'],
  ['fpr_start_level_readback_result_001', '0b5df739e1d9c1879e206a39fd6197bb0575d22cfa3760a3b41331f420960354', 'onboarding_nodes/fn_tournament_level_readback_result'],
];

// Keep the installed reference snapshot immutable. Insert only after its permission checks.
export function bindTournamentAudit(source) {
  const branch = '  return [null, null, msg];';
  assert.equal(source.split(branch).length, 2, 'Unexpected host authorization branch');
  return source.replace(branch, `  msg._authorizedTournamentLevel = { actorId, clientId: msg.payload.clientId, value: msg.payload.levelNumeric };
${branch}`);
}

export function patchCupOnlyLevels(source, expectedHash) {
  assert.equal(sha(source), expectedHash, 'Flow source hash mismatch');
  const flow = JSON.parse(source);
  const byId = new Map(flow.map(n => [n.id, n]));
  assert.equal(flow.length, byId.size, 'Duplicate node IDs');
  const incoming = id => flow.filter(n => n.wires?.flat().includes(id)).map(n => n.id);
  const validate = byId.get('c831f19741603796');
  const response = byId.get('14601d3a912ff692');
  assert.deepEqual(incoming(validate.id), ['lk_onboarding_fpr_in']);
  assert.deepEqual(byId.get('lk_onboarding_fpr_in').links, ['lk_onboarding_fpr_out']);
  assert.deepEqual(incoming('lk_onboarding_fpr_out'), ['cup_level_authorize']);
  assert.deepEqual(byId.get('cup_level_authorize').wires[2], ['lk_onboarding_fpr_out']);
  assert.deepEqual(validate.wires, [['96ea8bfe66d12ecb'], ['3f90429513df0f0c']]);
  assert.deepEqual(response.wires, [['e6f975c43dee9aed'], ['e0d31c6fb93d72b5'], ['3f90429513df0f0c']]);
  assert.deepEqual(byId.get('60fed6840a99b741').wires, [['cup_level_batch']]);
  assert.equal(byId.get('f17b8f6f69e3bc24').url, '/pade-prime/lk/games/ratings/live');
  assert.deepEqual(incoming('12cf2cf70d013992'), ['f17b8f6f69e3bc24']);
  assert.deepEqual(byId.get('12cf2cf70d013992').wires[1], ['6b522d88eb43e484']);
  assert.deepEqual(byId.get('6f2bb14c4fbe8460').wires[1], ['07fb4d7dba64245c']);
  assert.deepEqual(byId.get('07fb4d7dba64245c').wires[1], ['d4ba0757ee5bad65']);
  assert.deepEqual(byId.get('d4ba0757ee5bad65').wires[0], ['da65e8f99be1ff1a']);
  for (const [id, hash, file] of replacements) {
    const node = byId.get(id);
    assert.equal(node?.type, 'function', id);
    assert.equal(sha(node.func), hash, 'Unexpected function revision ' + id);
    if (file) {
      node.func = readFileSync(new URL('./nodered_' + file + '.js', import.meta.url), 'utf8');
    } else {
      // Preserve every other byte of the booking router, including payment guards.
      const start = node.func.indexOf('    const field = id => Array.isArray(profile?.customFields)');
      const card = node.func.indexOf('    ctx.cardProfile = { name:', start);
      const rating = node.func.indexOf('rating: grade ||', card);
      const end = node.func.indexOf(' };', rating);
      assert.ok(start > 0 && start < card && card < rating && rating < end);
      node.func = node.func.slice(0, start) + node.func.slice(card, rating)
        + 'rating: null, ratingNumeric: null' + node.func.slice(end);
    }
    if (id === 'cup_level_authorize') node.func = bindTournamentAudit(node.func);
  }
  validate.wires[0] = [response.id];
  for (const n of flow) {
    for (const target of [...(n.wires || []).flat(), ...(n.links || [])]) {
      assert.ok(byId.has(target), 'Missing flow target for ' + n.id);
    }
    if (n.type === 'function') assert.doesNotMatch(n.func, /eabfe27b|f9790818|9018d922/i, n.id);
  }
  assert.match(byId.get('0c63087697cb16c0').func, /CUP_CANONICAL/);
  assert.match(byId.get('21d3e90986ed5b82').func, /identityAliases.clientIds/);
  assert.equal(sha(byId.get('321cfd8582108cc7').func), '2f9582b0b5b2bd20c89381a4d69634a3b784ce40c21e8d7fbcf88186bb1a6cd9');
  return flow;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, hash, output] = process.argv.slice(2);
  assert.ok(input && hash && output, 'Expected INPUT SHA256 NEW_OUTPUT');
  const next = patchCupOnlyLevels(readFileSync(input), hash);
  writeFileSync(output, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
}
