const owner = global.get('levelCupTrainingV1');
if (typeof owner !== 'function' || env.get('LK_TRAINING_LEVEL_MODE') !== 'enforce'
  || env.get('LK_TRAINING_LEVEL_VIVA_TENANT') !== signed.tenantKey
  || !String(env.get('LK_TRAINING_LEVEL_GROUP_TYPE_IDS') || '').split(',').includes(String(signed.typeId)))
  return deny(503, 'TRAINING_CUP_UNAVAILABLE');
try {
  const result = await owner({ signed, authorization: 'Bearer ' + actorToken, stop: stopped });
  return [null, { req: msg.req, res: msg.res, statusCode: result.status === 'UNKNOWN' ? 202 : 200,
    headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json', 'Referrer-Policy': 'no-referrer' },
    payload: result }];
} catch {
  return deny(503, 'TRAINING_CUP_UNAVAILABLE');
}
