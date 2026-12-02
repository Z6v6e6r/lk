import { readFileSync } from 'node:fs';

export const LEVEL_PUBLIC_WHOLE_COURT_PREPARE = '/lk/level/whole-court/prepare';
export const LEVEL_PUBLIC_WHOLE_COURT_PAY = '/lk/level/whole-court/pay';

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

function activeWholeCourtCheckout(payment, now) {
  const checkout = payment.checkout;
  if (payment.state !== 'PENDING' || checkout?.provider !== 'VIVA'
    || !id(payment.providerTransactionId) || checkout.transactionId !== payment.providerTransactionId
    || !Number.isSafeInteger(checkout.expiresAt) || checkout.expiresAt <= now
    || typeof checkout.url !== 'string' || checkout.url.length > 2048
    || !/^https:\/\/[^\s\\#]+$/u.test(checkout.url) || !URL.canParse(checkout.url)) return null;
  const url = new URL(checkout.url);
  if (url.origin !== 'https://pay.vivacrm.ru' || url.username || url.password) return null;
  return { url: checkout.url, expiresAt: checkout.expiresAt };
}

function wholeCourtPaymentResponse(payment, actor, body, readAt) {
  if (!exactFields(payment, actor, actorFields) || payment.draftId !== body.draftId) return unavailable();
  if (payment.operationId !== body.operationId || payment.amountMinor !== body.acceptedAmountMinor)
    return denied(409, 'WHOLE_COURT_PAYMENT_CONFLICT');
  if (payment.currency !== 'RUB' || !['QUEUED', 'PENDING', 'UNKNOWN', 'PAID'].includes(payment.state)
    || (payment.state === 'PAID' && !id(payment.settlementId))) return unavailable();
  const checkout = readAt === undefined ? null : activeWholeCourtCheckout(payment, readAt);
  return json(payment.state === 'PAID' ? 200 : 202, { state: payment.state, draftId: payment.draftId,
    operationId: payment.operationId, amountMinor: payment.amountMinor, currency: 'RUB', ...(checkout ? { checkout } : {}) });
}

export function createLevelPublicWholeCourtPreparation(readers) {
  return createWholeCourtRoute(readers);
}

// The isolated payment owner must atomically compare the bound draft revision,
// claim the court window, persist the quote/admission/anchor and enqueue once.
// The worker rechecks freshness before first dispatch and retains the original
// operation ID through settlement or UNKNOWN recovery.
export function createIsolatedLevelPublicWholeCourtPayment(readers, paymentOwner) {
  if (typeof paymentOwner?.read !== 'function' || typeof paymentOwner?.enqueue !== 'function') {
    throw new TypeError('whole-court payment owner is unavailable');
  }
  return createWholeCourtRoute(readers, paymentOwner);
}

function createWholeCourtRoute({ authenticate, readDraft, readQuote, readAdmission, now = Date.now }, paymentOwner) {
  const path = paymentOwner ? LEVEL_PUBLIC_WHOLE_COURT_PAY : LEVEL_PUBLIC_WHOLE_COURT_PREPARE;
  return async request => {
    const url = new URL(request.url);
    if (url.pathname !== path || (paymentOwner && url.hostname !== '127.0.0.1')) return denied(404, 'NOT_FOUND');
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

      if (paymentOwner) {
        const existing = await paymentOwner.read(actor, body.draftId, request.signal);
        if (existing !== null) return wholeCourtPaymentResponse(existing, actor, body, now());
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

      if (paymentOwner) {
        if (!['OFF', 'SHADOW', 'ENFORCE'].includes(admission.mode) || !Number.isSafeInteger(admission.policyRevision)
          || admission.policyRevision < 0 || !Object.hasOwn(admission, 'anchor')
          || (admission.mode === 'ENFORCE' && !admission.anchor)) return unavailable();
        let payment;
        try {
          payment = await paymentOwner.enqueue({ actor, draft, quote, admission }, request.signal);
        } catch {
          return wholeCourtPaymentResponse({ ...actor, draftId: body.draftId, operationId: body.operationId,
            state: 'UNKNOWN', amountMinor: quote.amountMinor, currency: quote.currency }, actor, body);
        }
        if (payment === null) return denied(409, 'WHOLE_COURT_DRAFT_CONFLICT');
        return wholeCourtPaymentResponse(payment, actor, body);
      }

      return json(200, { state: 'PREPARED_FOR_PAYMENT_ADMISSION', draftId: draft.draftId, operationId: draft.operationId,
        amountMinor: quote.amountMinor, currency: quote.currency, levelRestriction: restriction.rule });
    } catch {
      return unavailable();
    }
  };
}
