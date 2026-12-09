const archive = msg._orbitArchive;
const result = msg.payload;
const now = Date.now();
const observed = archive ? Date.parse(archive.verifiedAt) : NaN;
const matched = result?.matchedCount === 1 && result.upsertedCount === 0
  && result.modifiedCount === 0 && result.upsertedId === null;
const inserted = result?.matchedCount === 0 && result.upsertedCount === 1 && result.modifiedCount === 0
  && result.upsertedId === archive?.transactionId;
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const subHab = archive?.version === 4 || archive?.version === 5;
const acknowledged = !msg.error && archive && result?.acknowledged === true && (matched || inserted)
  && (subHab ? uuid(archive.productId) && Number.isSafeInteger(archive.amountMinor) && archive.amountMinor > 0
    : archive.version === undefined && archive.productId === '0812fb95-970a-43ad-8475-eb3c1f48f5dd')
  && uuid(archive.transactionId)
  && now - observed >= 0 && now - observed <= 15000;
return {
  _msgid: msg._msgid, req: msg.req, res: msg.res,
  statusCode: acknowledged ? 200 : 503,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  payload: acknowledged ? archive.version === 5 ? {ok:true,checkoutClosure:{
    version:5,state:'PROVIDER_CARD_EXPIRED_UNPAID',productId:archive.productId,transactionId:archive.transactionId,
    amountMinor:archive.amountMinor,paid:false,closed:true,archived:true,verifiedAt:archive.verifiedAt,
  }} : { ok: true, directCheckoutClosure: {
    version: subHab ? 4 : 3, ...(subHab ? { amountMinor: archive.amountMinor } : {}), productId: archive.productId, transactionId: archive.transactionId,
    state: 'PROVIDER_CARD_EXPIRED_UNPAID', paid: false, closed: true,
    archived: true, verifiedAt: archive.verifiedAt,
  } } : { ok: false, code: 'ORBIT_ARCHIVE_UNAVAILABLE' },
};
