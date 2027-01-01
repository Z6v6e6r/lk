import { createHash } from 'node:crypto';
import { Script } from 'node:vm';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const key = 'summer_subscription_ra_product_cost_minor';

// Prepare only. The caller owns the protected settings backup, restart and readback.
// The counter already reads this global for new quotes. Existing invoices keep their stored amounts.
export function prepareRaPriceSettings(source, expectedSha256) {
  if (!Buffer.isBuffer(source) || digest(source) !== expectedSha256) throw Error('SETTINGS_DRIFT');
  const text = source.toString('utf8');
  const marker = '\n    functionGlobalContext: {\n';
  const body = text.split(marker)[1]?.split('\n    },')[0];
  if (!Buffer.from(text).equals(source) || text.includes(key)
    || text.split(marker).length !== 2 || body?.includes('...')
    || text.match(/^\s*['"]?functionGlobalContext['"]?\s*:/gm)?.length !== 1) {
    throw Error('SETTINGS_CONFLICT');
  }
  const candidate = Buffer.from(text.replace(marker, marker + '        ' + key + ': 2680000,\n'));
  try { new Script(candidate.toString('utf8'), { filename: 'settings.js' }); }
  catch { throw Error('SETTINGS_INVALID'); }
  return { candidate, sha256: digest(candidate) };
}
