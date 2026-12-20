import crypto from 'node:crypto';
import util from 'node:util';
import { historyActorAllowed } from './stationMessageHistory.mjs';
import { smEqual, smId, smKeys, smMongoIdentity, smStream, smUuid } from './stationMembershipLifetime.mjs';
import { requestKey, stationMessageReceiptProof, stationPhotoValid, stationPhotoReceiptValid, stationPhotoUsesVersions, stationPhotoVersionIdValid, STATION_PHOTO_MAX_BYTES } from './stationMessageProof.mjs';

export const STATION_PHOTO_ROUTE = '/lk/communities/:communityId/message-photos';

const photoDigest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const photoNonceLength = 12;
const photoTagLength = 16;

export async function prepareStationPhoto(body, sharp, storageMode) {
  if (!smKeys(body, ['requestId', 'caption', 'jpeg']) || !smUuid(body.requestId) || body.requestId.length !== 36 ||
      typeof body.caption !== 'string' || body.caption.length > 8000 || typeof body.jpeg !== 'string' ||
      body.jpeg.length > 4 * Math.ceil(STATION_PHOTO_MAX_BYTES / 3) || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.jpeg)) {
    throw Error('STATION_PHOTO_INVALID');
  }
  const input = Buffer.from(body.jpeg, 'base64');
  if (input.length > STATION_PHOTO_MAX_BYTES || input.length < 4 ||
      input[0] !== 255 || input[1] !== 216 || input.toString('base64') !== body.jpeg) throw Error('STATION_PHOTO_INVALID');

  const image = sharp(input, { limitInputPixels: 1600 * 1600, failOn: 'warning' });
  const metadata = await image.metadata();
  if (metadata.format !== 'jpeg' || !metadata.width || !metadata.height ||
      metadata.width > 1600 || metadata.height > 1600) throw Error('STATION_PHOTO_INVALID');
  const bytes = await image.rotate().jpeg({ quality: 72 }).toBuffer();
  const caption = body.caption.trim();
  const photo = { sha256: photoDigest(bytes), size: bytes.length, hasCaption: Boolean(caption),
    ...(storageMode === undefined ? {} : { storageMode }) };
  if (!stationPhotoValid(photo)) throw Error('STATION_PHOTO_INVALID');
  return { requestId: body.requestId, text: caption || 'Фото', photo, bytes };
}

function stationPhotoObjectKey(id, photo, uploadId) {
  if (!smUuid(id) || id.length !== 36 || (uploadId !== undefined && !smUuid(uploadId))) throw Error('STATION_PHOTO_INVALID');
  if (photo.storageMode === 'sealed-versioned') return 'lk-station-chat/sealed-v1/' + uploadId;
  return 'lk-station-chat/v1/' + id + '/' + photo.sha256 + (uploadId ? '-' + uploadId : '') + '.jpg';
}

function checkStationPhotoBytes(photo, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== photo.size || photoDigest(bytes) !== photo.sha256) {
    throw Error('STATION_PHOTO_INTEGRITY');
  }
}

function stationPhotoSealed(storage, photo) {
  const sealed = photo.storageMode === 'sealed-versioned';
  if (sealed ? (!Buffer.isBuffer(storage.encryptionKey) || storage.encryptionKey.length !== 32) : storage.encryptionKey !== undefined) {
    throw Error('STATION_PHOTO_STORAGE_UNAVAILABLE');
  }
  return sealed;
}

const stationPhotoAad = (input, photo) => Buffer.from(JSON.stringify([input.Bucket, input.Key, photo.sha256]));

function sealStationPhoto(storage, input, photo, bytes) {
  const nonce = crypto.randomBytes(photoNonceLength);
  const cipher = crypto.createCipheriv('aes-256-gcm', storage.encryptionKey, nonce, { authTagLength: photoTagLength });
  cipher.setAAD(stationPhotoAad(input, photo));
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}

function openSealedStationPhoto(storage, input, photo, envelope) {
  const headerLength = photoNonceLength + photoTagLength;
  const nonce = envelope.subarray(0, photoNonceLength);
  const decipher = crypto.createDecipheriv('aes-256-gcm', storage.encryptionKey, nonce, { authTagLength: photoTagLength });
  decipher.setAAD(stationPhotoAad(input, photo));
  decipher.setAuthTag(envelope.subarray(photoNonceLength, headerLength));
  try { return Buffer.concat([decipher.update(envelope.subarray(headerLength)), decipher.final()]); }
  catch { throw Error('STATION_PHOTO_INTEGRITY'); }
}

async function getStationPhotoObject(storage, input, photo) {
  const sealed = stationPhotoSealed(storage, photo);
  const contentType = sealed ? 'application/octet-stream' : 'image/jpeg';
  const contentLength = photo.size + (sealed ? photoNonceLength + photoTagLength : 0);
  const signal = util.transferableAbortController().signal.constructor.timeout(5000);
  const response = await storage.client.send(new storage.sdk.GetObjectCommand(input), { abortSignal: signal });
  const { Body: body } = response;
  try {
    if (input.VersionId && response.VersionId !== input.VersionId) throw Error('STATION_PHOTO_INTEGRITY');
    if (response.ContentType !== contentType || response.ContentLength !== contentLength) throw Error('STATION_PHOTO_INTEGRITY');
    const chunks = [];
    let received = 0;
    const abort = () => body.destroy();
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      for await (const chunk of body) {
        received += chunk.length;
        if (received > contentLength) throw Error('STATION_PHOTO_INTEGRITY');
        chunks.push(chunk);
      }
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener('abort', abort);
    }
    if (received !== contentLength) throw Error('STATION_PHOTO_INTEGRITY');
    const stored = Buffer.concat(chunks, received);
    const bytes = sealed ? openSealedStationPhoto(storage, input, photo, stored) : stored;
    checkStationPhotoBytes(photo, bytes);
    return { bytes, versionId: response.VersionId };
  } finally {
    body?.destroy();
  }
}

export async function readStationPhotoObject(storage, id, photo) {
  if (!stationPhotoReceiptValid(photo)) throw Error('STATION_PHOTO_INVALID');
  const input = { Bucket: storage.bucket, Key: stationPhotoObjectKey(id, photo, photo.object?.uploadId),
    ...(photo.object === undefined ? {} : { VersionId: photo.object.versionId }) };
  return (await getStationPhotoObject(storage, input, photo)).bytes;
}

export async function putStationPhotoObject(storage, id, photo, bytes) {
  if (!stationPhotoValid(photo)) throw Error('STATION_PHOTO_INVALID');
  checkStationPhotoBytes(photo, bytes);
  const versioned = stationPhotoUsesVersions(photo);
  const sealed = stationPhotoSealed(storage, photo);
  // A new key per attempt avoids overwrites even if an S3-compatible provider
  // silently ignores If-None-Match. The community CAS picks the stored locator.
  const uploadId = versioned ? crypto.randomUUID() : undefined;
  const input = { Bucket: storage.bucket, Key: stationPhotoObjectKey(id, photo, uploadId) };
  const body = sealed ? sealStationPhoto(storage, input, photo, bytes) : bytes;
  let versionId;
  try {
    const response = await storage.client.send(new storage.sdk.PutObjectCommand({
      ...input,
      Body: body,
      ContentLength: body.length,
      ContentType: sealed ? 'application/octet-stream' : 'image/jpeg',
      ...(versioned
        ? { ContentMD5: crypto.createHash('md5').update(body).digest('base64') }
        : { ChecksumSHA256: Buffer.from(photo.sha256, 'hex').toString('base64'), IfNoneMatch: '*' }),
    }), { abortSignal: util.transferableAbortController().signal.constructor.timeout(5000) });
    versionId = response?.VersionId;
  } catch {
    // A lost ACK may be reconciled only at the same key.
    ({ versionId } = await getStationPhotoObject(storage, input, photo));
  }
  if (!versioned) return true;
  if (!stationPhotoVersionIdValid(versionId)) throw Error('STATION_PHOTO_VERSION_REQUIRED');
  await getStationPhotoObject(storage, { ...input, VersionId: versionId }, photo);
  return { uploadId, versionId };
}

export function stationPhotoReadRequest(params, query, actor) {
  if (!smId(params?.communityId) || !smUuid(params?.messageId) || params.messageId.length !== 36 || Object.keys(query || {}).length || !smId(actor?.id)) {
    throw Error('STATION_PHOTO_REQUEST_INVALID');
  }
  return { communityId: params.communityId, messageId: params.messageId, actor: { id: actor.id } };
}

export function stationPhotoMessageAllowed(request, row) {
  if (!row || row.communityId !== request.communityId || row.id !== request.messageId ||
      !smId(row.actorId) || !smUuid(row.requestId) || !stationPhotoReceiptValid(row.photo)) return false;
  return stationMessageReceiptProof({
    key: requestKey(row.actorId, row.requestId), requestId: row.requestId, actorId: row.actorId, communityId: request.communityId,
  }, row);
}

export function stationPhotoAccess(request, community, message) {
  try {
    if (!historyActorAllowed(community, request.actor) || community.id !== request.communityId) return false;
    const identity = smMongoIdentity(community);
    if (!identity || !smEqual(identity, message.communityIdentity)) return false;
    if (message.streamId === undefined) return true;
    const stream = smStream(community);
    return stream?.streamId === message.streamId && stream.publishedSequence >= message.sequence;
  } catch { return false; }
}
