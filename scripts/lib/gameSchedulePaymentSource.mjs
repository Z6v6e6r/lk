import { createHash } from 'node:crypto';

// Build a separate schedule candidate. The historical enforcement contract and
// the active graph must keep their original, independently reviewed sources.
const pins = {
  'fn_game_confirm_write_ack.js': '3f08577e6f0014eae059d8a117e51eca5fbd7c52eba6105f1ba7bd9b07e10735',
  'fn_get_by_id_resp.js': '6456ce747d8533e27996b693621f85c0cd7264153c010bb5e000421f16f904be',
  'fn_list_normalize.js': '355db4a4ea94e4fab1ff5918842eeb891e4bca0f4b9e0e6a3f8a080b6b8692c7',
  'fn_patch.js': 'db5679e6d006da7925cc04ef9c4d4541f845425d74881f7cba4192f4e60a7c7a',
  'fn_create.js': 'b9b38b86805094c287ab473a0f51a697d899a69c8b13ce690538f978f4af15b7',
  'fn_game_payment_confirm_router.js': 'd5606ece01b42d4275e5d53b7a40fb5fb78be015b92d9675d41ae8f984226e16',
};
const sha = text => createHash('sha256').update(text).digest('hex');
function replace(source, anchor, next) {
  if (source.split(anchor).length !== 2) throw Error('Schedule payment source drift');
  return source.replace(anchor, () => next);
}

export function gameSchedulePaymentSource(name, source) {
  if (!Object.hasOwn(pins, name)) return source;
  if (sha(source) !== pins[name]) throw Error('Schedule payment source hash mismatch');
  if (name === 'fn_game_confirm_write_ack.js') {
    return replace(source, '  payload: record,', `  payload: record.metadata?.schedulePaymentVersion === 1
    ? { ...record, payment: { ...record.payment, transactionId: undefined } }
    : record,`);
  }
  if (name === 'fn_get_by_id_resp.js') {
    const marker = 'msg.payload = redactPhoneData(selected);';
    return replace(source, marker, `${marker}
if (msg.payload?.metadata?.schedulePaymentVersion === 1 && msg.payload?.payment) {
  delete msg.payload.payment.transactionId;
}`);
  }
  if (name === 'fn_list_normalize.js') {
    return replace(source, '  return redactPhoneData(withoutHeavyPhotos);', `  const safe = redactPhoneData(withoutHeavyPhotos);
  if (safe?.metadata?.schedulePaymentVersion === 1 && safe?.payment) delete safe.payment.transactionId;
  return safe;`);
  }
  if (name === 'fn_patch.js') {
    const marker = 'const privateGame = msg._organizerGuardSnapshot?.privateGame;';
    return replace(source, marker, `${marker}
if (privateGame?.metadata?.schedulePaymentVersion === 1) {
  if (privateGame.status === "PAYMENT_PENDING" || Object.hasOwn(body, "payment")
      || String(body.status || "").toUpperCase() === "PAID") {
    msg.statusCode = 409;
    msg.payload = { code: "GAME_PAYMENT_CONFIRM_REQUIRED", error: "Ожидается подтверждение оплаты" };
    return [null, msg, msg, null];
  }
  if (Object.hasOwn(body, "metadata")) {
    body.metadata = { ...(isObj(body.metadata) ? body.metadata : privateGame.metadata), schedulePaymentVersion: 1 };
  }
}`);
  }
  if (name === 'fn_create.js') {
    // The transaction identifier is a lookup hint only. The existing claim,
    // tenant, revision and durable readback checks still govern publication.
    const marker = '    paid: resolvedPaid,';
    const withId = replace(source, marker, `    ...(metadataInput.schedulePaymentVersion === 1 && settings.payMode === "self" && metadataInput.source === "games_widget"
      && (mode === "draft" || mode === "confirm") && typeof payment.transactionId === "string"
      && /^[A-Za-z0-9_-]{1,128}$/.test(payment.transactionId)
      ? { transactionId: payment.transactionId } : {}),
${marker}`);
    const audit = 'const auditEventType = mode === "draft"';
    return replace(withId, audit, `delete record.metadata.scheduleTransactionBound;
if (record.metadata.schedulePaymentVersion === 1 && record.payment.transactionId) {
  record.metadata.scheduleTransactionBound = true;
}
${audit}`);
  }
  const lookup = '  const payment = asArray(split.payments).find((item) => (';
  let text = replace(source, lookup, `  const self = record.settings?.payMode === "self";
  if (self) {
    const ids = recordBookingIds(record);
    const tx = record.payment?.transactionId;
    const amount = record.payment?.amount;
    if (record.metadata?.schedulePaymentVersion !== 1 || record.metadata.scheduleTransactionBound !== true
      || record.metadata.source !== "games_widget" || record.metadata.splitPayment != null
      || record.payment?.paymentRef !== ctx.paymentRef || record.metadata.paymentRef !== ctx.paymentRef
      || record.payment?.paymentMethod !== "WIDGET" || typeof tx !== "string"
      || !/^[A-Za-z0-9_-]{1,128}$/.test(tx) || ids.length !== 1
      || !Array.isArray(record.payment.bookingIds) || record.payment.bookingIds.length !== 1
      || record.payment.bookingIds[0] !== ids[0] || !toStr(record.organizer?.id)
      || typeof amount !== "number" || !Number.isSafeInteger(Math.round(amount * 100))
      || Math.round(amount * 100) <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6
      || (record.booking?.vivaExerciseId && record.booking?.exerciseId !== record.booking.vivaExerciseId)
      || tenantKey !== readEnv("PADLHUB_PLATFORM_TENANT_KEY")) {
      return fail(ctx, 409, "GAME_PAYMENT_EVIDENCE_INCOMPLETE", "Не удалось проверить черновик оплаты корта");
    }
    ctx.scheduleSelf = true;
  }
  const payment = self ? { transactionId: record.payment.transactionId, amount: record.payment.amount }
    : asArray(split.payments).find((item) => (`);
  text = replace(text, '    splitPayment: {\n        ...split,', '    ...(ctx.scheduleSelf ? {} : { splitPayment: {\n        ...split,');
  text = replace(text, 'organizerPaymentConfirmationSource: "viva_transaction_readback",\n      },',
    'organizerPaymentConfirmationSource: "viva_transaction_readback",\n      } }),');
  text = replace(text, '  transactionId === ctx.transactionId\n', `  (!ctx.scheduleSelf || (bookingIds.length === 1 && exerciseIds.length === 1
    && clientIds.length === 1 && Number.isSafeInteger(providerAmountMinor)))
  && transactionId === ctx.transactionId
`);
  text = replace(text, 'if (ctx.step === "token_lookup") {', `if (ctx.record?.metadata?.schedulePaymentVersion === 1 && (ctx.step === "transaction_lookup" || ctx.step === "token_lookup")
    && (msg.error || !Number.isInteger(msg.statusCode) || msg.statusCode < 200 || msg.statusCode >= 300)) {
  return fail(ctx, 503, "GAME_PAYMENT_PROVIDER_READ_FAILED", "Нет подтверждения от платёжного сервиса");
}
if (ctx.step === "token_lookup") {`);
  const business = text.slice(text.indexOf('const TOKEN_URL'))
    .replace('  lkDiagnostic({ code, httpStatus: statusCode, outcome: "refused" });\n', '');
  return replace(text, 'a956766184f16afb4b6185fd5956776ba7a98c00140a44f207e4b470ebccf324', sha(business));
}
