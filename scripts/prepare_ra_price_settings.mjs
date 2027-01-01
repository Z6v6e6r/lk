import { createHash } from 'node:crypto';
import { Script } from 'node:vm';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const key = 'summer_subscription_ra_product_cost_minor';

function prepareSettings(source, expectedSha256) {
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

function updatePin(source, expectedSha256, pattern, before, after) {
  if (!Buffer.isBuffer(source) || digest(source) !== expectedSha256) throw Error('PROFILE_DRIFT');
  const text = source.toString('utf8');
  if (!Buffer.from(text).equals(source) || text.split(before).length !== 2 || !text.includes(pattern)) {
    throw Error('PROFILE_CONFLICT');
  }
  const candidate = Buffer.from(text.replace(before, after));
  try { new Script(candidate.toString('utf8')); }
  catch { throw Error('PROFILE_INVALID'); }
  return { candidate, sha256: digest(candidate) };
}

// Never install settings alone. The receipt profile loads a hash-checked wrapper,
// which in turn checks the exact base settings. Preserve both integrity checks.
// The caller rehearses the profile and owns protected backups and rollback.
export function prepareRaPriceProfile(source, pins) {
  const settings = prepareSettings(source.settings, pins.settings);
  const wrapper = updatePin(source.wrapper, pins.wrapper, "check(base, '" + pins.settings + "');",
    pins.settings, settings.sha256);
  const selector = updatePin(source.selector, pins.selector,
    "const stationPhotoSettingsSha256 = '" + pins.wrapper + "';", pins.wrapper, wrapper.sha256);
  return { settings, wrapper, selector };
}
