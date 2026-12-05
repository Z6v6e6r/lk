import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildExactGraphContract, validateReviewedFlowContract } from './nodered_reviewed_flow_deploy/runtime_contract.mjs';

const inputProfiles = new Map([
  ['339b1cb39b9245d984a2c0ba57c766aaa2b39dbdc3b4649bfd832d33d263f03c', '147-disk-20261203T122732Z'],
  ['062d7b8864b1524d825b6e1c830b5fe1f40d0930413a8080bc224ab688f48a3e', '147-disk-20261203T122732Z-level-b3'],
  ['4886a34263f7e1d953d8c7a0773042df74e923c491759e20c85bb4770d63101f', '147-disk-20261203T1349Z'],
  ['7212cbe192a410d080a50dc7548a21740505019dfd399f9cc962133526eb3be2', '147-disk-20261203T1349Z-level-b3'],
]);
const ids = {
  tab: '4b91e2a2413688db',
  post: 'legacy_roster_bridge_post_20260816',
  options: 'legacy_roster_bridge_options_20260816',
  optionsFn: 'legacy_roster_bridge_options_fn_20260816',
  prepare: 'legacy_roster_bridge_prepare_20260816',
  request: 'legacy_roster_bridge_http_20260816',
  response: 'legacy_roster_bridge_response_20260816',
  reply: 'legacy_roster_bridge_http_response_20260816',
  projectionRead: 'legacy_roster_bridge_find_20260816',
};
const pins = {
  tab: '9978bf7e1a3633474a8e5d2b51ffff6c40f41d0e175a91cf549307472d55a004',
  post: 'd2241c79ddc42252b310991838f9fbff2c2e65e0b74e1750832b98847790730a',
  options: 'a62ad31223bb4d586184c009ddb0afd6e45863cb297946a913f663edd3e01884',
  optionsFn: 'c2dd2719887c4944152b930a5d78bf479f819a94470d7a24c6f5b7e55b237ad9',
  prepare: 'dc22744c2dded547d42bb916d5e684593f21e18eb7f3e0e9206ad5468ca9188e',
  request: '1a1dead652c8699f2f996f3f1e81099b24ed1a3b0f06ce85b881509ee73b9f1b',
  response: 'fa8f6f5a9d59e2783824cd9b0502309dab2c9bc331a25f05f0f6aa906d6c9325',
  reply: '507445abbf7fc1ce6c7aa751c447f5dad7c10d28ecec596021e78be7ce985b8f',
  projectionRead: '6b3db8b2cc8fd3faa162c532b5b25434f877ff35ecf9d6d9fb39a059e3973436',
};
const command = 'CONFIRM_LEGACY_PERSONAL_INVITATION';
const sha = value => createHash('sha256').update(value).digest('hex');

export function buildLegacyInvitationResponseSource() {
  const ordinary = readFileSync(new URL('./nodered_games_nodes/fn_legacy_roster_bridge_response.js', import.meta.url), 'utf8');
  const reply = readFileSync(new URL('./nodered_games_nodes/fn_level_lk1_invitation_reply.js', import.meta.url), 'utf8');
  const anchor = 'const projection =';
  const parts = ordinary.split(anchor);
  if (parts.length !== 2) throw Error('LEVEL invitation response source drift');
  return parts[0] + reply + '\n' + anchor + parts[1];
}

function scopeInvitationFunction(filename, original, condition) {
  const source = filename === 'fn_legacy_roster_bridge_response.js'
    ? buildLegacyInvitationResponseSource()
    : readFileSync(new URL('./nodered_games_nodes/' + filename, import.meta.url), 'utf8');
  if (!source.includes(JSON.stringify(command))) throw Error('LEVEL invitation function source drift: ' + filename);
  // The captured projection writer predates the #592 promotion CAS. Use the current source for
  // the new command only. Existing commands still execute the captured functions and projection.
  const result = 'if (' + condition + ') {\n' + source + '\n}\n' + original;
  new Function('msg', 'env', 'global', result);
  return result;
}

// Offline composition. Only the exact LK1 route is changed, using a retained reviewed disk capture.
export function composeLevelLk1InvitationBridge(liveBytes) {
  const sourceSha256 = sha(liveBytes);
  const sourceProfile = inputProfiles.get(sourceSha256);
  if (!sourceProfile) throw Error('LEVEL LK1 invitation graph preimage drift');
  const source = JSON.parse(liveBytes);
  const original = new Map(source.map(node => [node.id, node]));
  for (const [role, id] of Object.entries(ids)) {
    const node = original.get(id);
    if (!node || sha(JSON.stringify(node)) !== pins[role]) {
      throw Error('LEVEL LK1 invitation node preimage drift: ' + role);
    }
  }
  const prepare = original.get(ids.prepare);
  const request = original.get(ids.request);
  const response = original.get(ids.response);
  const delta = new Map([
    [ids.prepare, { ...prepare, func: scopeInvitationFunction('fn_legacy_roster_bridge_prepare.js', prepare.func,
      'typeof msg.payload?.command === "string" && msg.payload.command.trim().toUpperCase() === ' + JSON.stringify(command)) }],
    // Node-RED 4.0.9 emits transport failures only to a Catch node when senderr is true. This
    // exact graph has no Catch on the bridge request and its response already sanitizes errors.
    [ids.request, { ...request, senderr: false }],
    [ids.response, { ...response, func: scopeInvitationFunction('fn_legacy_roster_bridge_response.js', response.func,
      'msg._legacyRosterBridge?.command === ' + JSON.stringify(command)) }],
  ]);
  const candidate = source.map(node => delta.get(node.id) ?? node);
  const candidateBytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
  const contract = buildExactGraphContract({ liveBytes, candidateBytes, deploymentId: 'local-level-lk1-invitation-bridge',
    allowedChanges: [{ id: ids.prepare, fields: ['func'] }, { id: ids.request, fields: ['senderr'] },
      { id: ids.response, fields: ['func'] }], allowedAdditionIds: [] });
  validateReviewedFlowContract({ liveBytes, candidateBytes, contract });

  const sourceGraphSha256 = sha(JSON.stringify(source));
  const inverseGraphSha256 = sha(JSON.stringify(candidate.map(node => delta.has(node.id) ? original.get(node.id) : node)));
  if (inverseGraphSha256 !== sourceGraphSha256) throw Error('LEVEL LK1 invitation inverse graph drift');
  return { candidateBytes, report: {
    sourceProfile, sourceGraphSha256, inverseGraphSha256, rollbackFileSha256: sourceSha256, contract,
    liveMutationAuthorized: false,
  } };
}
