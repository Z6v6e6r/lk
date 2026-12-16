// Offline only. Produces a single candidate from a verified 147 snapshot.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sharedPolicy, splitPolicy } from './lib/zavidovoPolicy.mjs';

const catalog = '22ee96a6857b3a35';
const router = '8f7bd5b482fe9763';
const gateway = 'lk_subscription_booking_router_20260804';
const preview = 'lk_subscription_price_preview_20260908_router';
const composite = 'f6c011b9337a4508';
const preimages = new Map([
  [catalog, '1f8fa70b8db31dfc58afc055264dd8e962c3f9c31200ca4f12659bf35a713307'],
  [router, '0c18bacc9885a7075eba234f6d1765450eb9b40263a4f6323beb99a02252e864'],
  [gateway, '0433790b4b33ceedec67f4d099a58478c62aeeb447252a5181648f2e299bc78b'],
  [preview, 'e1f05251de1e50df9da3f2bb264672d3e62a1027cd3b9cb32c43363319e99fd0'],
  [composite, '06c6540c848a28eccae9b17bdaa05dc1ebc186c01cd1a4fd0b685f67fb95cf20'],
  // Context builders are pinned too, though no changes to them are necessary.
  ['f3f9a60354d394da', 'c30cd6a761c258331b36a59d287c3170b916b534bf0326aa28d0783c981a7a33'],
  ['e92e68bf3f08a70c', '8b312b97a75112d8e10d13642be649cd795f77a506c4925152338b6854c2b074'],
]);

const insert = (source, anchor, code, after = false) => {
  const i = source.indexOf(anchor);
  if (i < 0 || i !== source.lastIndexOf(anchor)) throw new Error('Zavidovo anchor drift: ' + anchor);
  const pos = i + (after ? anchor.length : 0);
  return source.slice(0, pos) + '\n' + code + '\n' + source.slice(pos);
};

const deny = (requirePrice) => `
  const launchError = zavidovoSplitError(ctx, ${requirePrice});
  if (launchError) return fail(409, "Проверьте дату и стоимость разовой оплаты в Завидово", { code: launchError });`;

function split(source) {
  // Before any new exercise, booking, or subscription preflight. Existing settlement
  // and compensation states must still be able to finish.
  let s = insert(source, 'const continueSplitAfterVerifiedPrice = (ctx) => {', deny(true) + `
  if (ctx.action === "create" && zavidovoPeriod(ctx.studioId, ctx.date) === "opening"
    && ctx.step !== "zavidovo_available") {
    ctx.step = "zavidovo_available";
    const outputs = endUserRequest(ctx, "/products/master-services/" + encodeURIComponent(ctx.masterServiceId) + "/timeslots");
    msg.method = "POST";
    msg.headers["Content-Type"] = "application/json";
    msg.payload = { date: ctx.date, trainers: { type: "NO_TRAINER" }, roomFormat: "FULL_ROOM",
      subServiceIds: ctx.subServiceIds };
    return outputs;
  }`, true);
  s = insert(s, 'if (!isOk(msg.statusCode)) {', `
if ((ctx.step === "zavidovo_available" || ctx.step === "zavidovo_join_exercise")
  && (msg.error || !isOk(msg.statusCode))) {
  return fail(409, "Не удалось подтвердить доступность игры", { code: "ZAVIDOVO_UNCONFIRMED" });
}`);
  s = insert(s, 'const continueSplitAfterTrustedLocation = (ctx) => {', deny(false), true);
  s = insert(s, 'const continueSplitAfterToken = (ctx) => {', deny(false) + `
  if (ctx.action === "join" && zavidovoPeriod(ctx.studioId, ctx.date) === "opening") {
    ctx.step = "zavidovo_join_exercise";
    return adminRequest(ctx, "GET", "/exercises/" + encodeURIComponent(ctx.exerciseId));
  }`, true);
  s = insert(s, 'if (ctx.step === "ordinary_exact_price") {', `
  if (zavidovoPeriod(ctx.studioId, ctx.date) === "opening") {
    const quote = msg.payload?.[zavidovoCourt(ctx.roomId)];
    if (!quote || quote.from !== zavidovoOpeningAmount(ctx.fromTime, ctx.toTime)
      || (quote.to != null && quote.to !== quote.from)) {
      return fail(409, "Стоимость открытия не подтверждена", { code: "ZAVIDOVO_PRICE_UNCONFIRMED" });
    }
  }`, true);
  const response = 'const responsePayload = buildSplitPaymentResponse(ctx, msg.payload, ctx.transaction);';
  if (s.split(response).length !== 3) throw new Error('Zavidovo transaction response drift');
  s = s.replaceAll(response, response + `
  if (zavidovoPeriod(ctx.studioId, ctx.date) === "opening"
    && (responsePayload.toPayMinor !== ctx.shareAmountMinor
      || (msg.payload?.toPay ?? ctx.transaction?.toPay) !== ctx.shareAmountMinor)) {
    return fail(409, "Сумма оплаты не подтверждена. Проверьте бронь перед повторной попыткой.",
      { code: "ZAVIDOVO_PAYMENT_UNCONFIRMED", transactionId: responsePayload.transactionId });
  }`);
  s = insert(s, 'if (ctx.step === "ordinary_price_studios") {', `
if (ctx.step === "zavidovo_available") {
  const slots = msg.payload?.byTrainer?.NO_TRAINER?.slots;
  const start = Date.parse(ctx.date + "T" + ctx.fromTime + "+03:00");
  const valid = Array.isArray(slots) && slots.flat(4).some(slot => {
    if (slot?.studioId !== ctx.studioId || slot.roomId !== ctx.roomId
      || slot.subServiceId !== zavidovoCourt(ctx.roomId)
      || (slot.date != null && slot.date !== ctx.date) || Date.parse(slot.timeFrom) !== start) return false;
    const duration = /^PT(?:(\\d+)H)?(?:(\\d+)M)?$/.exec(slot.availableDuration);
    return duration && Number(duration[1] || 0) * 60 + Number(duration[2] || 0) >= ctx.durationMinutes;
  });
  if (!valid) return fail(409, "Выбранное время недоступно. Обновите расписание", { code: "ZAVIDOVO_UNAVAILABLE" });
  return continueSplitAfterVerifiedPrice(ctx);
}
if (ctx.step === "zavidovo_join_exercise") {
  if (!zavidovoMatchesExercise(ctx, msg.payload?.data || msg.payload)) {
    return fail(409, "Обновите данные игры в Завидово", { code: "ZAVIDOVO_GAME_MISMATCH" });
  }
  return startRoomStudioVerification(ctx);
}`);
  s = insert(s, 'const subscriptionProduct = pickBestSubscriptionProduct(products, requestedClientSubscriptionId);',
    'const openingCourt = zavidovoPeriod(ctx.studioId, ctx.date) === "opening";');
  s = s.replace('const subscriptionProduct = pickBestSubscriptionProduct(products, requestedClientSubscriptionId);',
    'const subscriptionProduct = openingCourt ? null : pickBestSubscriptionProduct(products, requestedClientSubscriptionId);');
  s = insert(s, 'const selectedProductType = resolveProductType(selectedProduct.raw);', `
  if (openingCourt && (selectedMode !== "one_time" || selectedProductType !== "SERVICE"
    || resolveTransactionPaymentMethod(ctx) === "SUBSCRIPTION" || zavidovoSplitError(ctx, true))) {
    return fail(409, "Недоступна разовая оплата", { code: "ZAVIDOVO_ONE_TIME_ONLY" });
  }`, true);
  return s + '\n' + splitPolicy;
}

function subscriptionBooking(source) {
  const anchor = 'if (residencyIdentity(ctx)) {\n    if (msg.error || !isHttpOk(msg.statusCode)) return lk1Stop(ctx,\'RESIDENCY_TARGET_UNAVAILABLE\');';
  const start = source.indexOf('if (ctx.step === "exercise") {');
  const end = source.indexOf('if (isSpanishTrainingExercise(exercise)) {', start);
  if (start < 0 || end <= start) throw new Error('Zavidovo exercise phase missing');
  return source.slice(0, start) + insert(source.slice(start, end), anchor, `
  if (!msg.error && isHttpOk(msg.statusCode)) {
    const target = unwrapRecord(msg.payload);
    if (target && resolveCategory(target) === "open_game"
      && zavidovoScope(toStr(target.studio?.id || target.studioId), exerciseRoomId(target), eventDate(target)) !== "ordinary") {
      return finishError(ctx, 409, "Выберите разовую оплату в Завидово", { code: "ZAVIDOVO_ONE_TIME_ONLY" });
    }
  }`) + source.slice(end) + '\n' + sharedPolicy;
}

function subscriptionPreview(source) {
  const check = `
  if (zavidovoScope(ctx.target.stationId, ctx.target.roomId, ctx.target.startsAt?.slice(0, 10),
    ctx.target.masterServiceId) !== "ordinary") return stop("ZAVIDOVO_ONE_TIME_ONLY", 409);`;
  const s = insert(source, "if (ctx.existingGame) return find('game', { id: ctx.target.gameId }, 5);", check, true);
  return insert(s, "return http('exercise', `/end-user/api/v1/${ctx.tenantKey}/exercises/${ctx.exerciseId}`);", check)
    + '\n' + sharedPolicy;
}

export function composeZavidovo(flow) {
  const byId = new Map(flow.map(node => [node.id, node]));
  if (byId.size !== flow.length) throw new Error('Duplicate flow identifiers');
  for (const [id, hash] of preimages) {
    const node = byId.get(id);
    if (node?.type !== 'function' || createHash('sha256').update(node.func).digest('hex') !== hash) {
      throw new Error('Unreviewed function: ' + id);
    }
  }
  const edits = new Map([
    [catalog, readFileSync(new URL('./nodered_onboarding_nodes/fn_onboarding_stations.js', import.meta.url), 'utf8')],
    [router, split(byId.get(router).func)],
    [gateway, subscriptionBooking(byId.get(gateway).func)],
    [preview, subscriptionPreview(byId.get(preview).func)],
    [composite, insert(byId.get(composite).func, 'const nowIso = new Date().toISOString();', `
const launchBooking = built.value.compositeBooking;
if ([launchBooking.studioId, launchBooking.stationId].some(id => zavidovoPeriod(id, launchBooking.date) !== "ordinary")) {
  return fail(409, "Выберите обычную бронь корта в Завидово", { code: "ZAVIDOVO_REGULAR_BOOKING_ONLY" });
}`) + '\n' + sharedPolicy],
  ]);
  return flow.map(node => edits.has(node.id) ? { ...node, func: edits.get(node.id) } : node);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , input, output] = process.argv;
  if (!input || !output || resolve(input) === resolve(output)) throw new Error('Expected separate input and output paths');
  const candidate = composeZavidovo(JSON.parse(readFileSync(input, 'utf8')));
  writeFileSync(output, JSON.stringify(candidate), { mode: 0o600, flag: 'wx' });
}
