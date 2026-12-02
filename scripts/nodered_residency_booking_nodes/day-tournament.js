function routeResidencyDayTournament(ctx, exercise) {
  const expected = ctx.expectedResidency7291AmountMinor;
  const exact = !msg.error && isHttpOk(msg.statusCode) && toStr(exercise?.id) === ctx.exerciseId
    && [7291, "7291"].includes(exercise?.direction?.id) && [839, "839"].includes(exercise?.type?.id)
    && managedExternalEventTypeId(exercise) === "viva:direction:7291:type:839"
    && resolveCategory(exercise) === "tournament";
  if (ctx.caller !== "http" || ctx.action !== "book" || !exact || !residencyIdentity(ctx)) {
    return expected === undefined ? null
      : finishError(ctx, 409, "Не удалось подтвердить условия записи по резидентству", {
        code: "RESIDENCY_7291_TARGET_UNVERIFIED",
      });
  }
  if (env.get("SUBSCRIPTIONS_RESIDENCY_7291_CHECKOUT_ENABLED") !== "true") {
    return finishError(ctx, 503, "Запись по резидентству пока недоступна", {
      code: "RESIDENCY_7291_CHECKOUT_DISABLED",
    });
  }
  if (!Number.isSafeInteger(expected) || expected < 0 || expected > 1_000_000) {
    return finishError(ctx, 409, "Подтвердите стоимость записи по резидентству", {
      code: "RESIDENCY_7291_QUOTE_CHANGED",
    });
  }
  const admissionUrl = tournamentAdmissionUrl(ctx);
  const token = env.get("TOURNAMENT_OWNER_INTEGRATION_TOKEN");
  if (!admissionUrl?.endsWith("/subscription-admission") || typeof token !== "string" || token.length < 32) {
    return lk1Stop(ctx, "RESIDENCY_7291_OWNER_UNAVAILABLE");
  }
  ctx.residency7291Url = admissionUrl.replace(/\/subscription-admission$/, "/residency-7291");
  return prepareManagedHttp(ctx, "residency_7291_checkout", "POST", ctx.residency7291Url, {
    operationId: ctx.operationId,
    clientSubscriptionId: ctx.clientSubscriptionId,
    expectedAmountMinor: expected,
  }, {
    Authorization: ctx.authHeader,
    "X-Cup-Integration-Token": token,
    "Content-Type": "application/json",
    Accept: "application/json",
  });
}

function finishResidencyDayTournament(ctx) {
  const reply = unwrapRecord(msg.payload);
  const url = ctx.residency7291Url;
  const pending = () => lk1Stop(ctx, "RESIDENCY_7291_OUTCOME_UNRESOLVED");
  if (!url || msg.error || msg.url !== url || msg.responseUrl !== url || msg.method !== "POST"
    || msg.followRedirects !== false || msg.maxRedirects !== 0) return pending();
  if ([400, 401, 403, 409, 503].includes(msg.statusCode)) {
    const rawCode = reply?.code ?? reply?.details?.code;
    const code = typeof rawCode === "string" && (/^RESIDENCY_7291_[A-Z0-9_]{4,80}$/.test(rawCode)
      || ["LEVEL_NOT_ALLOWED", "GENDER_NOT_ALLOWED", "CAPACITY_FULL"].includes(rawCode))
      ? rawCode : "RESIDENCY_7291_REJECTED";
    return finishError(ctx, msg.statusCode, "Не удалось подтвердить условия записи по резидентству", { code });
  }
  const stableId = value => typeof value === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(value);
  if (!isHttpOk(msg.statusCode) || reply?.operationId !== ctx.operationId
    || reply.clientSubscriptionId !== ctx.clientSubscriptionId || reply.exerciseId !== ctx.exerciseId
    || !stableId(reply.bookingId) || !stableId(reply.transactionId)
    || reply.amountMinor !== ctx.expectedResidency7291AmountMinor) return pending();
  const paid = reply.state === "CONFIRMED";
  if (paid ? reply.paymentUrl != null : reply.state !== "PAYMENT_REQUIRED" || reply.amountMinor <= 0) return pending();
  let paymentUrl = null;
  if (!paid) {
    if (typeof reply.paymentUrl !== "string") return pending();
    try {
      const link = new tournamentOwnerUrl.URL(reply.paymentUrl);
      if (link.protocol !== "https:" || link.username || link.password) return pending();
      paymentUrl = reply.paymentUrl;
    } catch { return pending(); }
  }
  msg.statusCode = 200;
  msg.headers = responseHeaders();
  msg.payload = {
    ok: true, state: "CONFIRMED", operationId: ctx.operationId, exerciseId: ctx.exerciseId,
    clientSubscriptionId: ctx.clientSubscriptionId, bookingId: reply.bookingId, transactionId: reply.transactionId,
    paid, toPayMinor: reply.amountMinor, toPay: reply.amountMinor / 100, subscriptionVisitCount: 0, paymentUrl,
    ...(paid ? { residency7291Settlement: true } : {}),
  };
  delete msg.error;
  return emit(OUTPUT_FINAL);
}
