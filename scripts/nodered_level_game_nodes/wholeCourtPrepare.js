const respond = (statusCode, payload) => ({
  req: msg.req, res: msg.res, statusCode, payload,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const invalid = () => respond(400, { code: 'WHOLE_COURT_REQUEST_INVALID' });
const unavailable = () => respond(503, { code: 'WHOLE_COURT_PREPARATION_UNAVAILABLE' });
try {
  const request = msg.req;
  if (request?.method !== 'POST' || request.originalUrl !== '/lk/level/whole-court/prepare'
    || !/^application\/json(?:\s*;|$)/i.test(request.headers?.['content-type'] ?? '')
    || !msg.payload || Buffer.byteLength(JSON.stringify(msg.payload)) > 1024) return invalid();
  const prepare = global.get('levelWholeCourtPrepareV1');
  if (typeof prepare !== 'function') return unavailable();
  const result = await prepare({ authorization: request.headers.authorization, command: msg.payload });
  return respond(result.status, result.body);
} catch {
  return unavailable();
}
