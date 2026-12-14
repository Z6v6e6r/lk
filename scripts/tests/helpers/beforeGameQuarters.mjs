import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Reconstruct the frozen pre-quarter source for older release-contract tests.
// The new bytes have no deployment authority.
export function beforeGameQuarters(text) {
  const sha = value => createHash('sha256').update(value).digest('hex');
  assert.equal(sha(text), '662c889021dc851d79d25ed049a8de2ee10d52a1ce462f24b6f529e7dd74ab29');
  const remove = (start, end) => {
    const index = text.indexOf(start);
    const stop = text.indexOf(end, index);
    assert.ok(index >= 0 && stop > index);
    text = text.slice(0, index) + text.slice(stop);
  };
  remove('  // The composed HUB has already', '  if (ctx.caller === "split_create_preflight") {');
  remove('if (ctx.step === "quarter_rating") {', 'if (ctx.step === "managed_join_owner_recovery_find") {');
  text = text.replace('9e9c8ad2d390a44fa2a191ac755709489ec9d36468d7d0382f1f0111b476c063', 'f6527f4fc896eff87b7e2c715fa57b852edac3c8ebd1a6ffdd5d6658a618607a');
  assert.equal(sha(text), '2976af4e782a9998930d0c9c6fb3d4218521458a0fb33f9cdefe66df51f30d16');
  return text;
}
