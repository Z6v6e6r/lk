import { openVivaCallbackCustody, vivaCallbackHandler } from '../lib/levelCallbackCustody.mjs';

// The raw callback service must be outside the Node-RED restart boundary.
// The host supplies the original issuer verifier and two independent receipt
// readers. A transport ACK is not evidence that either consumer committed.
export function connectCallback({ path, epoch, key, verify, relay, cupSupport, intervalMs = 1000 }) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 100 || intervalMs > 60000)
    throw Error('CALLBACK_INTERVAL_INVALID');
  const legs = { relay, 'cup-support': cupSupport };
  for (const leg of Object.values(legs)) {
    if (typeof leg?.deliverOriginal !== 'function' || typeof leg?.readOriginal !== 'function')
      throw Error('CALLBACK_RECEIVER_REQUIRED');
  }
  const receiver = {
    readOriginal: (event, attempt) => legs[event.leg].readOriginal(event, attempt),
    deliverOriginal: (event, attempt) => legs[event.leg].deliverOriginal(event, attempt),
  };
  const inbox = openVivaCallbackCustody(path, { epoch, key, verify, receiver });
  const handler = vivaCallbackHandler(inbox);
  let closing = false, running, inFlight = 0, last;
  const drain = () => {
    if (closing) return Promise.resolve([]);
    running ??= inbox.drain().then(rows => {
      last = rows.map(row => row.state);
      return rows;
    }).finally(() => { running = undefined; });
    return running;
  };
  const timer = setInterval(() => {
    drain().catch(() => { last = ['UNAVAILABLE']; });
  }, intervalMs);
  timer.unref();
  return Object.freeze({
    async handle(req, res) {
      if (closing) { res.writeHead(503); res.end(); return; }
      inFlight++;
      try { await handler(req, res); } finally { inFlight--; }
    },
    drain,
    status: () => ({ closing, inFlight, draining: !!running, last: last?.slice() }),
    async close(nextEpoch) {
      closing = true;
      clearInterval(timer);
      if (inFlight) throw Error('CALLBACK_INGRESS_BUSY');
      await running;
      if (nextEpoch !== undefined && !inbox.handoff(nextEpoch)) throw Error('CALLBACK_EPOCH_CONFLICT');
      inbox.close();
    },
  });
}
