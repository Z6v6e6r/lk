'use strict';

const photoSendRoute = '/lk/communities/:communityId/message-photos';
const photoReadRoute = photoSendRoute + '/:messageId';
const sendPath = /^\/lk\/communities\/[^/]+\/message-photos\/?$/;
const readPath = /^\/lk\/communities\/[^/]+\/message-photos\/[^/]+\/?$/;
const maxPhotoRequestBytes = 736 * 1024;
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function reject(response, status, error) {
  response.setHeader('Cache-Control', 'no-store');
  response.status(status).json({ error });
}

// The primary process also serves unrelated routes on its direct listener.
// Check the matched Express route and transport peer, never proxy headers.
module.exports = function stationPhotoHttpIngress(request, response, next) {
  const route = request.route?.path;
  if (route !== photoSendRoute && route !== photoReadRoute) return next();
  const canonicalPath = route === photoSendRoute ? sendPath : readPath;
  if (!canonicalPath.test(request.path) || !loopback.has(request.socket?.remoteAddress)) {
    return reject(response, 404, 'STATION_PHOTO_NOT_FOUND');
  }
  if (route !== photoSendRoute || request.method !== 'POST') return next();

  const { 'content-length': length, 'content-encoding': encoding, 'transfer-encoding': transfer } = request.headers;
  if (encoding && encoding.toLowerCase() !== 'identity') return reject(response, 415, 'STATION_PHOTO_ENCODING');
  if (transfer || typeof length !== 'string' || !/^\d+$/.test(length)) {
    return reject(response, 411, 'STATION_PHOTO_LENGTH_REQUIRED');
  }
  if (Number(length) > maxPhotoRequestBytes) return reject(response, 413, 'STATION_PHOTO_TOO_LARGE');
  return next();
};
