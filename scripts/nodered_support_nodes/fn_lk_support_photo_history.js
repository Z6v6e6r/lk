// The old history still serves text. Only the authenticated author receives newly uploaded private photos.
const actor = msg._communityPolicyAuthFailure ? null : msg._verifiedCommunityActor;
const phone = (value) => {
  const digits = typeof value === "string" ? value.replace(/\D/g, "") : "";
  if (digits.length === 10) return "7" + digits;
  return /^8\d{10}$/.test(digits) ? "7" + digits.slice(1) : digits;
};
const actorPhone = phone(actor?.phone);
if (Array.isArray(msg.payload?.messages)) {
  msg.payload.messages = msg.payload.messages.map((row) => {
    if (!Array.isArray(row.attachments) || !row.attachments.length) return row;
    const own = Boolean(actor?.id && actorPhone && row.meta?.lkVerifiedPhoto === true
      && row.connector === "LK_WEB_MESSENGER" && row.direction === "INBOUND" && row.senderRole === "CLIENT"
      && row.externalUserId === actor.id && row.externalChatId === "lk:" + actor.id
      && phone(row.phone) === actorPhone);
    // Raw legacy external images and managed references must not leave the public history.
    return { ...row, attachments: own ? row.attachments.filter((item) =>
      item?.mediaRef && item.mediaScope && item.url === item.mediaRef) : [] };
  });
}
delete msg._verifiedCommunityActor;
delete msg._communityPolicyAuthFailure;
delete msg._lkSupportPhotoRead;
msg.headers = { ...msg.headers, "Cache-Control": "private, no-store", Vary: "Authorization" };
return msg;
