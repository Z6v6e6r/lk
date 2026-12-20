import { residencyReplace } from './residencyBookingSources.mjs';

export function composeResidencyCreateRecoveryRouter(source) {
  const identityAnchor = 'const identityMoneyOwned = (ctx, rows, exercise) => {';
  const purchaseWindow = `const residencyNewCreateWindow = (ctx, row, exercise) => {
  if (!residencyIdentity(ctx) || ctx.caller !== "split" || ctx.managedAction !== "CREATE_GAME"
    || resolveCategory(exercise) !== "open_game"
    || row.status !== "NEW" || row.activationDate != null || row.expirationDate != null
    || row.holdUntil || row.frozenUntil || row.frozenAt || row.isFrozen === true) return null;
  const prospective = ctx.action === "book" && ctx.lk1BeforeCreate === true
    && ctx.lk1ApprovedActor === ctx.actorClientId;
  const bound = ctx.lk1CreateBinding?.operationKey === "lk1-product:"
    + JSON.stringify([ctx.tenantKey, ctx.actorClientId, ctx.operationId])
    && typeof ctx.lk1CreateBinding.fingerprint === "string";
  if (!prospective && !bound) return null;
  try {
    return validateResidencyBookingContext(ctx.residencyContext, ctx.clientSubscriptionId,
      Date.now(), residencyTarget(ctx, exercise), "CREATE_GAME").binding;
  } catch {
    return null;
  }
};
`;
  source = residencyReplace(source, identityAnchor, purchaseWindow + identityAnchor);
  source = residencyReplace(source,
    "  if ((!firstUse && row.status !== 'ACTIVE') || !identitySelected",
    "  if ((!firstUse && row.status !== 'ACTIVE' && !residencyNewCreateWindow(ctx, row, exercise)) || !identitySelected");

  const moneyReadback = '    if (!firstUse) {\n      if (subscription.status !== "ACTIVE") {';
  source = residencyReplace(source, moneyReadback,
    '    const residencyPurchaseWindow = residencyNewCreateWindow(ctx, subscription, exercise);\n'
    + '    if (!firstUse && !residencyPurchaseWindow) {\n      if (subscription.status !== "ACTIVE") {');
  source = residencyReplace(source,
    '    } else if (!firstUse) {\n      if (activation !== null) {',
    '    } else if (!firstUse && !residencyPurchaseWindow) {\n      if (activation !== null) {');
  source = residencyReplace(source, '      observedAt: Date.now(), subscription\n',
    '      observedAt: Date.now(), subscription, residencyPurchaseWindow\n');
  source = residencyReplace(source, `    target.subscriptionValidity = {
      status: subscription.status,
      activationDate: subscription.activationDate, expirationDate: subscription.expirationDate
    };`, `    const paidWindow = ctx.lk1MoneyOwnership.residencyPurchaseWindow;
    target.subscriptionValidity = paidWindow ? {
      status: "ACTIVE", activationDate: paidWindow.activeFrom, expirationDate: paidWindow.activeTo
    } : {
      status: subscription.status,
      activationDate: subscription.activationDate, expirationDate: subscription.expirationDate
    };`);

  return residencyReplace(source,
    `const lk1Stop = (ctx, code, observed) => finishPending(ctx, "Запись или доплата требуют безопасной сверки",
  observed === undefined ? { code } : { code, observed });`, `const lk1Stop = (ctx, code, observed) => {
  // The prospective Residency branch has not reserved an operation or sent a create.
  if (ctx.caller === "split" && ctx.action === "book" && ctx.lk1BeforeCreate === true
    && ctx.managedAction === "CREATE_GAME" && residencyIdentity(ctx)
    && ctx.lk1ApprovedActor === ctx.actorClientId
    && ctx.exerciseId === \`preflight:\${ctx.operationId}\`
    && ["exercise", "residency_context", "lk1_money_owned_subscriptions"].includes(ctx.step)
    && !ctx.operationKey && !ctx.lk1 && !ctx.upstreamAttemptedAt && msg._splitCtx?.ownsExercise !== true) {
    return finishError(ctx, 409, "Не удалось подтвердить условия Резидентства. Обновите стоимость и попробуйте снова.", {
      code: "RESIDENCY_CREATE_REJECTED_BEFORE_DISPATCH", reasonCode: code, operationId: ctx.operationId
    });
  }
  return finishPending(ctx, "Запись или доплата требуют безопасной сверки",
    observed === undefined ? { code } : { code, observed });
};`);
}
