import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Reconstruct the frozen pre-quarter source for older release-contract tests.
// The new bytes have no deployment authority.
export function beforeGameQuarters(text) {
  const sha = value => createHash('sha256').update(value).digest('hex');
  // Preserve the frozen quarter pins. Only the exact Piter successor is
  // accepted, and the historical fixture must still reconstruct byte-for-byte.
  assert.equal(sha(text), 'a42aa45b2ceb7bd90e8fc9d87d9b779939c10f380f9ec2c5e3271094da530859');
  const beforePiter = value => value.replace(
    / {2}const \[productId\] = productIds;[\s\S]*?(?=\n};\n\nconst collectSubscriptionPurchaseDateEvidence)/,
    '  return productIds.length === 0 || productIds.some(id => id !== "4d43f97e-c71e-450b-8b99-02db47b4a64f");',
  ).replaceAll('На эту детскую тренировку можно записаться разово или по подходящему детскому абонементу.',
    'На детские тренировки действуют разовая оплата и абонемент «Падел.Дети».');
  assert.equal(sha(beforePiter(text)), '662c889021dc851d79d25ed049a8de2ee10d52a1ce462f24b6f529e7dd74ab29');
  const remove = (start, end) => {
    const index = text.indexOf(start);
    const stop = text.indexOf(end, index);
    assert.ok(index >= 0 && stop > index);
    text = text.slice(0, index) + text.slice(stop);
  };
  remove('  // The composed HUB has already', '  if (ctx.caller === "split_create_preflight") {');
  remove('if (ctx.step === "quarter_rating") {', 'if (ctx.step === "managed_join_owner_recovery_find") {');
  text = text.replace('9e9c8ad2d390a44fa2a191ac755709489ec9d36468d7d0382f1f0111b476c063', 'f6527f4fc896eff87b7e2c715fa57b852edac3c8ebd1a6ffdd5d6658a618607a');
  assert.equal(sha(beforePiter(text)), '2976af4e782a9998930d0c9c6fb3d4218521458a0fb33f9cdefe66df51f30d16');
  return text;
}
