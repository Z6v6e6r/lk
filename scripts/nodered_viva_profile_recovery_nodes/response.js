// Single exit for success and scoped catch. Project only the closed v1 envelope.
const unavailable = () => ({
  req: msg.req, res: msg.res, statusCode: 503,
  headers: { 'cache-control': 'no-store', 'content-type': 'application/json' },
  payload: { code: 'RECOVERY_CHECK_UNAVAILABLE' },
});
if (msg.error || !Array.isArray(msg.payload) || msg.payload.length !== 1
  || !Number.isSafeInteger(msg.validUntil) || Date.now() >= msg.validUntil * 1000
  || typeof msg.operationId !== 'string' || msg.proof?.operationId !== msg.operationId) return unavailable();
const data = msg.payload[0];
if (!Array.isArray(data?.source) || data.source.length !== 1 || data.source[0]?.present !== 1
  || !Array.isArray(data.results)) return unavailable();

function normalize(value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null;
  const digits = String(value).replace(/[^0-9]/g, '');
  if (digits.length === 10) return '7' + digits;
  if (digits.length === 11 && /^[78]/.test(digits)) return '7' + digits.slice(1);
  return null;
}

function check(rows, proof) {
  if (rows.length > 1500) return 'INCOMPLETE';
  const expected = proof.phoneE164.slice(1);
  let games = 0;
  for (const row of rows) {
    if (!Array.isArray(row?.people) || !row.people.length) return 'INCOMPLETE';
    let found = false;
    for (const p of row.people) {
      const fields = [p?.phone, p?.phoneNorm].filter(v => v != null && v !== '');
      if (!fields.length || fields.some(v => typeof v !== 'string' && !Number.isSafeInteger(v))) return 'INCOMPLETE';
      const numbers = fields.map(normalize);
      if (!numbers.includes(expected)) continue;
      if (numbers.some(n => n !== expected)) return 'CONFLICT';
      const ids = [p.id, p.clientId, p.playerId, p.userId].filter(v => v != null && v !== '');
      if (!ids.length || ids.some(id => typeof id !== 'string')) return 'INCOMPLETE';
      if (ids.some(id => id.toLowerCase() !== proof.providerClientId.toLowerCase())) return 'CONFLICT';
      found = true;
    }
    if (found && ++games > 500) return 'INCOMPLETE';
  }
  return 'CLEAR';
}

const verdict = check(data.results, msg.proof);
return {
  req: msg.req, res: msg.res, statusCode: 200,
  headers: { 'cache-control': 'no-store', 'content-type': 'application/json' },
  payload: JSON.stringify({ contractVersion: 1, operationId: msg.operationId, verdict }),
};
