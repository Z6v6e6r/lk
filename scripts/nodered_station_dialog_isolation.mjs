import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Offline transformation only. The reviewed-flow owner supplies the verified current tab.
// Never replace a complete flow or overwrite a function whose source has drifted.
const changes = [
  ['support_dialog_list_fn_prepare_001', 'dialog_list_prepare',
    'be043a1b3f221059d05fd5cdc4a903afdf5326329c97135de58a03fd7a82d5b6',
    '212b3188f1853b8da912411579e6c49b839c09ad08858e4f9ab12ccac44d4cc5'],
  ['support_dialog_messages_fn_prepare_001', 'dialog_messages_prepare',
    '8ef371277318152d243e5a4494180a8a105ae405f5a3030e4d45a6835e7cc8fe',
    'c47e1e447e0e840afc88822115ade3eff770d0a4e9afd78acfc9e2c17e1d55ef'],
  ['support_reply_fn_prepare_001', 'dialog_reply_prepare',
    'dd852cceaac6b398ad1171748445d39849cdc72387952a7f373b52f3c06b7235',
    '7fbe6d152a0e2a86169cab9240b63570668f1c1229ef5c266c2b829e3eff86ef'],
  ['support_event_fn_resolve_client_001', 'event_resolve_client',
    'ef2ff50d1b349b4591b9f0b2e1072d7053f722475217020c95c4ccc29bddb924',
    '1f7c1228b15869b419ccd85976e1733956f0b700501d4369098964f3a4e18e15'],
  ['support_event_fn_resolve_dialog_001', 'event_resolve_dialog',
    '715e4038406b28e75478c4630b38b4186ff67bbf0983bf4eabd1f6547387824e',
    '5b61fb488e59c683f3ea299485402c9f8ac6ee717b8e5a601238e83d0237c0a5'],
];
const digest = body => createHash('sha256').update(body).digest('hex');

export function isolateStationDialogs(nodes) {
  const replacements = new Map();
  for (const [id, name, before, after] of changes) {
    const matches = nodes.filter(node => node.id === id);
    if (matches.length !== 1 || matches[0].type !== 'function') throw new Error('Missing or ambiguous node ' + id);
    const func = readFileSync(new URL('./nodered_support_nodes/fn_support_' + name + '.js', import.meta.url), 'utf8');
    if (digest(func) !== after || ![before, after].includes(digest(matches[0].func))) {
      throw new Error('Unreviewed function version ' + id);
    }
    replacements.set(id, func);
  }
  return nodes.map(node => replacements.has(node.id) ? { ...node, func: replacements.get(node.id) } : node);
}
