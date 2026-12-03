import fs from 'node:fs';

const read = name => fs.readFileSync(new URL('../nodered_level_game_nodes/' + name + '.js', import.meta.url), 'utf8');
export function readLevelGamePolicyContract() {
  return new Function(read('rule') + '\n' + read('d04') + '\nreturn { levelGamePolicyContract, levelGameD04Result };')();
}
const replace = (source, anchor, replacement) => {
  if (source.split(anchor).length !== 2) throw new Error('LEVEL game source anchor drift: ' + anchor);
  return source.replace(anchor, () => replacement);
};

export function patchLevelGameCreate(source) {
  source = replace(source, 'if (reqPath.includes("/payment/confirm")) mode = "confirm";',
    'if (/\\/(?:payment\\/)?confirm(?:[/?]|$)/.test(reqPath)) mode = "confirm";');
  source = replace(source, 'const invitedPhonesFromPayload = uniq([', `
const levelRange = mode === "confirm" ? null : levelGameReadRule(settings);
if (mode !== "confirm" && !levelRange && (hasOwn(settings, "levelRestriction") || expectedRevision === null)) {
  const err = Object.assign({}, msg, { statusCode: 400,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    payload: { error: "Укажите обе границы уровня от 1 до 7.", details: { code: "LEVEL_RULE_INVALID" } } });
  return [null, err, null, null];
}
const invitedPhonesFromPayload = uniq([`);
  source = replace(source, '    ratingGame: typeof settings.ratingGame === "boolean" ? settings.ratingGame : null,',
    '    ...(levelRange ? { levelRestriction: levelRange.rule } : {}),\n'
    + '    ratingGame: typeof settings.ratingGame === "boolean" ? settings.ratingGame : null,');
  source = replace(source, 'const dbMsg = Object.assign({}, msg, {', `
const { settings: levelSettings, ...recordWithoutSettings } = record;
const levelSettingsWrite = Object.fromEntries(Object.entries(levelSettings)
  .filter(([key]) => key !== "levelRestriction"
    && (mode !== "confirm" && expectedRevision === null || !["minRating", "maxRating"].includes(key)))
  .map(([key, value]) => ["settings." + key, value]));
const dbMsg = Object.assign({}, msg, {`);
  source = replace(source, '      ...record,\n      resultRosterSnapshot,',
    '      ...recordWithoutSettings,\n      ...levelSettingsWrite,\n      resultRosterSnapshot,');
  source = replace(source, '      createdAt: nowIso,\n    },\n    $push:', `
      createdAt: nowIso,
      ...(levelRange && expectedRevision === null ? { "settings.levelRestriction": levelRange.rule } : {}),
    },
    $push:`);
  return read('rule') + '\n' + source;
}

export function patchLevelFutureGameWriteAck(source) {
  return read('rule') + '\n' + replace(source, 'const exact = (', `
const expectedRange = ctx.update?.$setOnInsert?.["settings.levelRestriction"];
const savedRange = record.settings?.levelRestriction;
const exactRange = expectedRange === undefined || (expectedRange === null
  ? savedRange === null
  : levelGameExplicit(savedRange)?.rule?.minLevel === expectedRange.minLevel
    && savedRange.maxLevel === expectedRange.maxLevel);
const exact = (exactRange &&`);
}

export function levelFutureGameRangeSource() {
  return [read('rule'), read('futureRange')].join('\n');
}

export function levelGamePolicySource() {
  return [read('rule'), read('d04'), read('access')].join('\n');
}

export function patchLevelGamePatch(source) {
  return replace(source, '["chatUrl", "inviteUrl", "settings", "payment", "invite", "archived"].forEach(assignIfPresent);', `
["chatUrl", "inviteUrl", "payment", "invite", "archived"].forEach(assignIfPresent);
// Update only the existing editable fields without touching either rule encoding.
if (isObj(body.settings)) {
  const editable = ["ratingGame", "isPrivate", "payMode"];
  const settingsPatch = Object.fromEntries(editable.filter(key => hasOwn(body.settings, key))
    .map(key => [key, body.settings[key]]));
  for (const [key, value] of Object.entries(settingsPatch)) setDoc["settings." + key] = value;
  if (Object.keys(settingsPatch).length) responsePatch.settings = settingsPatch;
}`);
}

export function patchLevelSplitCreatePrepare(source) {
  source = replace(source, 'const body = msg.payload && typeof msg.payload === "object" ? msg.payload : {};', `
const body = msg.payload && typeof msg.payload === "object" ? msg.payload : {};
const levelHeaderOperation = toStr(msg.req?.headers?.["idempotency-key"] || msg.req?.headers?.["Idempotency-Key"]);
const levelQueryOperation = toStr(msg.req?.query?.operationId);
if (levelHeaderOperation && levelQueryOperation && levelHeaderOperation !== levelQueryOperation) {
  return fail(400, "Идентификаторы операции не совпадают.", { code: "LEVEL_OPERATION_MISMATCH" });
}
const levelGameRange = levelGameReadRule(body.settings);
if (!levelGameRange) {
  return fail(400, "Укажите обе границы уровня от 1 до 7.", { code: "LEVEL_RULE_INVALID" });
}`);
  source = replace(source, '  action: "create",\n  step: "token",',
    '  action: "create",\n  levelGameRange, levelGameTenant: readEnv("PADLHUB_PLATFORM_TENANT_KEY") || readEnv("VIVA_TENANT_KEY"),\n  step: "token",');
  const legacyOperation = '  operationId: toStr(msg.req?.query?.operationId) || paymentRef,';
  const operation = '  operationId: levelHeaderOperation || levelQueryOperation || paymentRef,';
  if (source.includes(legacyOperation)) {
    source = replace(source, legacyOperation, operation);
  } else {
    // The deployed variant assigns the operation in the subscription gateway, after pricing.
    // Bind that same operation before the LEVEL check without altering the later gateway.
    const opening = 'msg._splitCtx = {\n  action: "create",';
    if (/^\s*operationId\s*:/m.test(source)) throw new Error('LEVEL split CREATE operation source drift');
    source = replace(source, opening, opening + '\n' + operation);
  }
  return read('rule') + '\n' + source;
}

export function patchLevelSplitJoinPrepare(source) {
  source = replace(source, '  action: "join",\n  step: "token",',
    '  action: "join",\n  levelGameRange: rows.length === 1 ? levelGameReadRule(game.settings) : null,'
    + '\n  levelGameJoinContext: rows.length === 1 ? levelGameStoredJoinContext(game) : null,'
    + '\n  levelGameAccess: rows.length === 1 ? game : null,'
    + '\n  levelGameReservationId: levelGameInvitationId(body.canonicalReservationId),'
    + '\n  levelGameTenant: toStr(game.tenantKey),\n  step: "token",');
  return [levelGamePolicySource(), source].join('\n');
}

export function patchLevelSplitRouter(source, cashCreateDbOutput) {
  source = replace(source, '    gameId: toStr(ctx.gameId) || null,\n    paymentRef: ctx.paymentRef,',
    '    gameId: toStr(ctx.gameId) || null,\n    paymentRef: ctx.paymentRef,'
    + '\n    ...(ctx.action === "create" && ctx.levelGameRange ? { levelRestriction: ctx.levelGameRange.rule } : {}),');
  source = replace(source, '      toPayMinor: 0,\n      toPay: 0,',
    '      toPayMinor: 0,\n      toPay: 0,'
    + '\n      ...(ctx.action === "create" && ctx.levelGameRange ? { levelRestriction: ctx.levelGameRange.rule } : {}),');
  source = replace(source, 'const buildBookingRequest = (ctx) => {',
    'const buildBookingRequest = (ctx) => {\n  if (ctx.action === "join") {'
    + '\n    const level = levelGameSplitGate(ctx, "join");\n    if (level) return level;\n  }');
  const managedPreflight = '    const preflight = ctx.managedCreateBinding';
  const legacyPreflight = '// Read-only preflight is advisory. Never skip the real-exercise booking gateway.';
  const createGate = '    if (!ctx.managedCreateReservation && !(ctx.lk1CreateBinding && typeof lk1CreateDispatchBound === "function")) {'
    + '\n      const level = levelGameSplitGate(ctx, "create");'
    + '\n      if (level) return level;\n    }';
  if (source.includes(managedPreflight)) {
    source = replace(source, managedPreflight, createGate + '\n' + managedPreflight);
  } else {
    const opening = 'const continueSplitAfterVerifiedPrice = (ctx) => {\n  if (ctx.action === "create") {\n';
    source = replace(source, opening + legacyPreflight, opening + createGate + '\n' + legacyPreflight);
  }
  const hubAck = '      if (!lk1CreateDispatchBound(ctx)) return fail(409, "HUB CREATE requires durable confirmation");';
  if (source.includes('const lk1CreateDispatchBound =')) {
    source = replace(source, hubAck, hubAck
      + '\n      if (!levelGameCreateProofFresh(ctx, levelGameCreateTarget(ctx))) {'
      + '\n        return fail(202, "Допуск к созданию игры требует сверки.", { code: "HUB_CREATE_LEVEL_CONFIRMATION_PENDING" });'
      + '\n      }');
  }
  const next = 'const ctx = msg._splitCtx && typeof msg._splitCtx === "object" ? msg._splitCtx : null;';
  source = replace(source, next, next + '\nif (ctx && ["level_game_profile", "level_game_evaluate", "level_game_invitation"].includes(ctx.step))'
    + ' return levelGameSplitRead(ctx);');
  if (source.includes('const paidJoinReadState =')) {
    source = replace(source, '    if (!paidJoinGameValid(ctx, game)) return paidJoinPending();',
      '    if (!paidJoinGameValid(ctx, game)) return paidJoinPending();'
      + '\n    ctx.levelGameRange = levelGameReadRule(game.settings);'
      + '\n    ctx.levelGameJoinContext = levelGameStoredJoinContext(game);'
      + '\n    ctx.levelGameTenant = toStr(game.tenantKey);'
      + '\n    ctx.levelGameAccess = game;'
      + '\n    delete ctx.levelGameProof;');
    source = replace(source, '    if (!claimed) return paidJoinPending();\n    ctx.step = "create_booking";',
      '    if (!claimed || !levelGameJoinProofFresh(ctx)) return paidJoinPending();\n    ctx.step = "create_booking";');
  }
  if (Number.isSafeInteger(cashCreateDbOutput)) {
    source = replace(source, '    ctx.step = "create_exercise";\n    return adminRequest(ctx, "POST", "/exercises", {',
      '    if (resolvePaymentMode(ctx.paymentMode) === "one_time" && !ctx.levelCashCreateDispatched)'
      + ' return levelCashCreateClaim(ctx);\n    ctx.step = "create_exercise";\n    return adminRequest(ctx, "POST", "/exercises", {');
    source = replace(source, 'const fail = (status, error, details) => {',
      'const fail = (status, error, details) => {\n  if (msg._splitCtx?.levelCashCreateDispatched)'
      + ' return levelCashCreatePending(msg._splitCtx);');
    source = replace(source, next, next + '\nif (ctx && String(ctx.step).startsWith("level_cash_create_"))'
      + ' return levelCashCreateRead(ctx);');
    const success = '  msg.payload = responsePayload;\n  return [null, msg, msg];';
    if (source.split(success).length !== 3) throw new Error('LEVEL cash CREATE response source drift');
    source = source.replaceAll(success,
      '  if (ctx.levelCashCreateDispatched) return levelCashCreateStore(ctx, responsePayload);\n' + success);
    source = 'const LEVEL_CASH_CREATE_DB_OUTPUT = ' + cashCreateDbOutput + ';\n' + read('cashCreate') + '\n' + source;
  }
  return [levelGamePolicySource(), read('createRange'), read('split'), source].join('\n');
}

export function patchLevelHubCreateRange(source) {
  if (!source.includes('if (ctx.step === "lk1_create_attempt_saved")')) return source;
  const replay = '    ctx.lk1 = JSON.parse(JSON.stringify(quote));';
  source = replace(source, replay, `
    if (ctx.managedAction === "CREATE_GAME"
      && ["split", "split_create_readonly_preflight"].includes(ctx.caller)) {
      // Only the authenticated readback can return the original range and reference.
      msg.statusCode = 202;
      msg.payload = { ok: true, state: "PENDING_CONFIRMATION", operationId: ctx.operationId,
        details: { code: "SPLIT_CREATE_RESULT_READBACK_REQUIRED" } };
      return emit(OUTPUT_FINAL);
    }
${replay}`);
  const race = '      if (ctx.lk1BeforeCreate === true) ctx.exerciseId = operation.exerciseId;';
  source = replace(source, race, `
      if (ctx.lk1BeforeCreate === true) {
        msg.statusCode = 202;
        msg.payload = { ok: true, state: "PENDING_CONFIRMATION", operationId: ctx.operationId,
          details: { code: "SPLIT_CREATE_RESULT_READBACK_REQUIRED" } };
        return emit(OUTPUT_FINAL);
      }`);
  const inlineInsert = '  const record = { _id: ctx.operationKey, tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId,';
  const multilineInsert = '  const record = {\n    _id: ctx.operationKey, tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId,\n'
    + '    clientSubscriptionId: ctx.clientSubscriptionId, operationId: ctx.operationId,';
  const insert = source.includes(inlineInsert) ? inlineInsert : multilineInsert;
  source = replace(source, insert,
    '  if (ctx.lk1BeforeCreate === true) {\n'
    + '    ctx.levelCreateAdmission = levelGameHubCreateAdmission(ctx, msg._splitCtx);\n'
    + '    if (!ctx.levelCreateAdmission) return lk1Stop(ctx, "LK1_CREATE_LEVEL_ADMISSION_UNAVAILABLE");\n'
    + '  }\n' + insert);
  const fields = '    state: "PREPARED", attempts: 0, lk1: JSON.parse(JSON.stringify(ctx.lk1)),';
  source = replace(source, fields, fields
    + '\n    ...(ctx.lk1BeforeCreate === true ? { levelCreateAdmission: ctx.levelCreateAdmission } : {}),');
  const claim = 'if (ctx.lk1 && ctx.lk1BeforeCreate === true) {\n    ctx.lk1.createAttemptedAt = now.toISOString();';
  source = replace(source, claim, 'if (ctx.lk1 && ctx.lk1BeforeCreate === true) {\n'
    + '    if (!levelGameCreateProofFresh(msg._splitCtx ?? {}, levelGameCreateTarget(msg._splitCtx ?? {}))) return lk1Stop(ctx, "LK1_CREATE_LEVEL_ADMISSION_NOT_OWNED");\n'
    + '    ctx.lk1.createAttemptedAt = now.toISOString();');
  const prepared = '    if (operation.state === "PREPARED") return preparePreaccept(ctx);';
  const recover = '    if (operation.state === "PREPARED") {\n'
    + '      if (ctx.lk1BeforeCreate === true) {\n'
    + '        ctx.levelCreateAdmission = levelGameRecoverHubCreateAdmission(ctx, msg._splitCtx, operation.levelCreateAdmission);\n'
    + '        if (!ctx.levelCreateAdmission) return lk1Stop(ctx, "LK1_CREATE_LEVEL_ADMISSION_NOT_OWNED");\n'
    + '      }\n'
    + '      return preparePreaccept(ctx);\n'
    + '    }';
  if (source.includes('if (ctx.step === "lk1_operation_find") {')) {
    const confirmedCheckout = '      return lk1Checkout(ctx);\n    }\n';
    source = replace(source, confirmedCheckout + prepared, confirmedCheckout + recover);
  } else {
    source = replace(source, prepared, recover);
  }
  const claimQuery = '      "lk1.createAttemptedAt": { $exists: false },';
  source = replace(source, claimQuery, claimQuery + '\n      levelCreateAdmission: ctx.levelCreateAdmission,');
  return [read('rule'), read('d04'), read('createRange'), source].join('\n');
}
