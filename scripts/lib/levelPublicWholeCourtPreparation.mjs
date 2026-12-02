import { readFileSync } from 'node:fs';

export const LEVEL_PUBLIC_WHOLE_COURT_PREPARE = '/lk/level/whole-court/prepare';

const ruleSource = readFileSync(new URL('../nodered_level_game_nodes/rule.js', import.meta.url), 'utf8');
const readRule = new Function(ruleSource + '\nreturn levelGameExplicit;')();
const id = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(value);
const money = value => Number.isSafeInteger(value) && value > 0 && value <= 10_000_000;
const instant = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const moscowDay = value => new Date(Date.parse(value) + 10_800_000).toISOString().slice(0, 10);
const actorFields = ['tenantId', 'tenantKey', 'actorId', 'providerClientId'];
const slotFields = ['slotId', 'stationId', 'roomId', 'startsAt', 'endsAt'];
const exactFields = (left, right, fields) => fields.every(field => left?.[field] === right?.[field]);
const json = (status, body) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const denied = (status, code) => json(status, { code });
const unavailable = () => denied(503, 'WHOLE_COURT_PREPARATION_UNAVAILABLE');

// Compose with read-only adapters in the isolated LK1 candidate. The HTTP boundary
// has no signing, claim, payment or provider-write dependency.
export function createLevelPublicWholeCourtPreparation({ authenticate, readDraft, readQuote, readAdmission, now = Date.now }) {
  return async request => {
    if (new URL(request.url).pathname !== LEVEL_PUBLIC_WHOLE_COURT_PREPARE) return denied(404, 'NOT_FOUND');
    if (request.method !== 'POST') return denied(405, 'METHOD_NOT_ALLOWED');
    const bearer = request.headers.get('authorization');
    if (!bearer || !/^Bearer [A-Za-z0-9._~-]{20,12000}$/.test(bearer)) return denied(401, 'ACTOR_REQUIRED');

    try {
      const actor = await authenticate(bearer, request.signal);
      if (!actor || !actorFields.every(field => id(actor[field]))) return denied(401, 'ACTOR_REQUIRED');
      let body;
      try {
        const reader = request.body?.getReader();
        const parts = [];
        let length = 0;
        while (reader) {
          const part = await reader.read();
          if (part.done) break;
          length += part.value.byteLength;
          if (length > 1024) {
            await reader.cancel();
            return denied(400, 'WHOLE_COURT_REQUEST_INVALID');
          }
          parts.push(part.value);
        }
        body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      } catch {
        return denied(400, 'WHOLE_COURT_REQUEST_INVALID');
      }
      if (!body || Object.keys(body).sort().join(',') !== 'acceptedAmountMinor,draftId,operationId'
        || !id(body.draftId) || !id(body.operationId) || !money(body.acceptedAmountMinor)) {
        return denied(400, 'WHOLE_COURT_REQUEST_INVALID');
      }

      const draft = await readDraft(actor, body.draftId, request.signal);
      if (!exactFields(draft, actor, actorFields) || draft.draftId !== body.draftId) return denied(404, 'DRAFT_NOT_FOUND');
      const restriction = readRule(draft.levelRestriction);
      const duration = (Date.parse(draft.endsAt) - Date.parse(draft.startsAt)) / 60000;
      if (draft.operationId !== body.operationId || !id(draft.revision)
        || ![draft.slotId, draft.stationId, draft.roomId].every(id) || !instant(draft.startsAt) || !instant(draft.endsAt)
        || ![60, 90, 120].includes(duration) || moscowDay(draft.startsAt) !== moscowDay(draft.endsAt)
        || Date.parse(draft.startsAt) <= now() || !restriction) {
        return denied(409, 'WHOLE_COURT_DRAFT_UNVERIFIED');
      }

      const quote = await readQuote(actor, draft, request.signal);
      const quoteMatches = () => exactFields(quote, actor, actorFields) && exactFields(quote, draft, slotFields)
        && quote.draftId === draft.draftId && quote.draftRevision === draft.revision && quote.operationId === draft.operationId
        && id(quote.quoteId) && quote.currency === 'RUB' && money(quote.amountMinor)
        && Number.isSafeInteger(quote.expiresAt) && quote.expiresAt > now();
      if (!quoteMatches()) return unavailable();
      if (quote.amountMinor !== body.acceptedAmountMinor) return denied(409, 'WHOLE_COURT_PRICE_CHANGED');

      const admission = await readAdmission(actor, draft, restriction.rule, request.signal);
      if (!admission || !exactFields(admission, actor, actorFields) || admission.draftId !== draft.draftId
        || admission.draftRevision !== draft.revision || admission.operationId !== draft.operationId
        || JSON.stringify(readRule(admission.levelRestriction)) !== JSON.stringify(restriction)
        || admission.expiresAt <= now() || !Number.isSafeInteger(admission.expiresAt)
        || Date.parse(draft.startsAt) <= now() || !quoteMatches()) return unavailable();
      if (admission.decision === 'DENY') return denied(409, 'WHOLE_COURT_LEVEL_DENIED');
      if (admission.decision !== 'ALLOW') return unavailable();

      return json(200, { state: 'PREPARED_FOR_PAYMENT_ADMISSION', draftId: draft.draftId, operationId: draft.operationId,
        amountMinor: quote.amountMinor, currency: quote.currency, levelRestriction: restriction.rule });
    } catch {
      return unavailable();
    }
  };
}
