const reject = () => {
  msg.statusCode = 400;
  msg.payload = { ok: false, code: 'INVALID_ANALYTICS_EVENT' };
  return [msg, null];
};
const input = msg.payload;
if (!input || typeof input !== 'object' || Array.isArray(input)
    || typeof input.event !== 'string' || !/^[a-zA-Z0-9_.:-]{1,96}$/.test(input.event)
    || Object.keys(input).some(k => k.startsWith('$') || k.includes('.') ||
      ['_id', 'lkDeliveryKeyV1', '__proto__', 'constructor', 'prototype'].includes(k))) return reject();
const digest = value => nodeCrypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now = new Date().toISOString();
const hasTime = typeof input.timestamp === 'string' && Number.isFinite(Date.parse(input.timestamp));
let doc = input;
if (input.event === 'client_error') {
  const clean = (() => {
    /* DIAGNOSTIC_CORE */
    const safe = sanitizeEvent(input.payload);
    if (input.payload?.code === 'SPLIT_LEAVE_INITIATED' &&
        (!safe?.leaveTrace || safe.source !== 'browser' || safe.eventKind !== 'client_error'
          || safe.method !== 'POST' || safe.routeTemplate !== '/lk/games/:gameId/split/leave'
          || safe.stage !== 'leave_initiator')) return null;
    // Keep an untrusted legacy envelope's identity stable without storing raw fields.
    const fallback = () => hasTime ? digest(input).slice(0, 32) : nodeCrypto.randomUUID();
    const suppliedId = input.payload?.diagnosticEventId;
    const validId = typeof suppliedId === 'string' && UUID.test(suppliedId);
    return sanitizeEvent({ ...safe, schemaVersion: 1, source: 'browser',
      eventKind: safe?.eventKind === 'suppression' ? 'suppression' : 'client_error',
      diagnosticEventId: validId ? suppliedId : fallback(),
      requestId: safe?.eventKind === 'suppression' ? undefined : safe?.requestId || fallback(),
      code: safe?.code || 'CLIENT_RUNTIME_ERROR', stage: safe?.stage || 'global_error',
      legacyEvent: !safe || safe.legacyEvent === true,
      deviceEventTime: safe?.deviceEventTime || input.timestamp, deviceClockTrusted: false,
      serverRelease: undefined, serverRequestId: undefined, serverTimeUtc: undefined, serverIngestTime: now });
  })();
  if (!clean) return reject();
  doc = { event: input.event, timestamp: clean.deviceEventTime || now, payload: clean };
} else if (input.event === 'customer_step_v1') {
  const clean = (() => {
    /* CUSTOMER_STEPS */
    return customerStep(input.payload);
  })();
  if (!clean) return reject();
  doc = { event: input.event, timestamp: now, payload: clean };
}
// Scope IDs by event kind. Legacy envelopes without an ID can be retried byte-for-byte.
// Never merge independent, unidentifiable samples on the basis of event name alone.
const id = doc.event === 'client_error' ? doc.payload?.diagnosticEventId : doc.eventId;
const stable = typeof id === 'string' && /^(?:[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(id);
const identity = doc.event === 'customer_step_v1' ? ['step', doc.payload] : stable ? ['id', id.toLowerCase()]
  : hasTime
    ? ['legacy', input] : ['sample', nodeCrypto.randomUUID()];
const lkDeliveryKeyV1 = digest([doc.event, identity]);
// Equality on the unique key lets concurrent upserts match the winner. The hint fails
// closed if the partial index is unavailable. Leave ObjectId generation to MongoDB.
msg.payload = [{ lkDeliveryKeyV1 }, { $setOnInsert: doc }, {
  upsert: true, hint: 'lk_analytics_delivery_v1', maxTimeMS: 5000,
  writeConcern: { w: 'majority', wtimeoutMS: 5000 },
}];
return [null, msg];
