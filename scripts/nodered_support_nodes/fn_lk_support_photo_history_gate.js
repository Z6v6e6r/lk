const header = msg.req?.headers?.authorization;
const hasPrivatePhotos = Array.isArray(msg.payload?.messages) && msg.payload.messages.some((row) =>
  row.meta?.lkVerifiedPhoto === true && Array.isArray(row.attachments) && row.attachments.some((item) => item?.mediaRef));
if (!hasPrivatePhotos || typeof header !== "string" || !/^Bearer[ \t]+\S{1,8192}$/i.test(header)) {
  return [null, msg];
}
msg._lkSupportPhotoRead = true;
return [msg, null];
