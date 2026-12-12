import { once } from 'node:events';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { createLevelPublicWholeCourtOwnerPreparation, LEVEL_PUBLIC_WHOLE_COURT_PREPARE,
  readWholeCourtJson, LEVEL_WHOLE_COURT_PREPARE_BODY_LIMIT } from '../lib/levelPublicWholeCourtPreparation.mjs';

export async function listenLevelWholeCourtPrepare(owners, { port = 0 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('Invalid whole-court prepare port');
  const runtime = owners.runtime;
  const prepare = runtime ? null : createLevelPublicWholeCourtOwnerPreparation(owners);
  const draftPath = '/lk/level/whole-court/draft';
  const server = createServer({ maxHeaderSize: 16384, requestTimeout: 18_000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    const send = (status, text) => {
      if (res.destroyed) return;
      res.statusCode = status;
      res.end(text);
    };
    const issue = req.url === draftPath && typeof runtime?.levelWholeCourtDraftV1 === 'function';
    if (!issue && (req.url !== LEVEL_PUBLIC_WHOLE_COURT_PREPARE || (runtime && !runtime.levelWholeCourtPrepareV1))) return send(404, '{"code":"NOT_FOUND"}');
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST');
      return send(405, '{"code":"METHOD_NOT_ALLOWED"}');
    }
    if (Number(req.headers['content-length'] ?? 0) > LEVEL_WHOLE_COURT_PREPARE_BODY_LIMIT) {
      return send(413, '{"code":"WHOLE_COURT_REQUEST_INVALID"}');
    }

    const disconnect = new AbortController();
    res.once('close', () => disconnect.abort());
    try {
      const request = new Request('http://127.0.0.1' + LEVEL_PUBLIC_WHOLE_COURT_PREPARE, {
        method: 'POST', duplex: 'half', body: Readable.toWeb(req),
        headers: { authorization: req.headers.authorization ?? '', 'content-type': req.headers['content-type'] ?? '' },
        signal: AbortSignal.any([disconnect.signal, AbortSignal.timeout(18_000)]),
      });
      if (runtime) {
        if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type'))) {
          return send(415, '{"code":"WHOLE_COURT_REQUEST_INVALID"}');
        }
        const command = await readWholeCourtJson(request.body, LEVEL_WHOLE_COURT_PREPARE_BODY_LIMIT);
        if (!command || disconnect.signal.aborted) return send(400, '{"code":"WHOLE_COURT_REQUEST_INVALID"}');
        const handler = issue ? runtime.levelWholeCourtDraftV1 : runtime.levelWholeCourtPrepareV1;
        const result = await handler({ authorization: request.headers.get('authorization'), command });
        return send(result.status, JSON.stringify(result.body));
      }
      const response = await prepare(request);
      return send(response.status, await response.text());
    } catch {
      return send(503, '{"code":"WHOLE_COURT_PREPARATION_UNAVAILABLE"}');
    }
  });
  server.setTimeout(18_000, socket => socket.destroy());
  const listening = once(server, 'listening');
  server.listen(port, '127.0.0.1');
  await listening;
  return server;
}
