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
  source = replace(source, 'const settings = isObj(body.settings) ? body.settings : {};', `
const settings = isObj(body.settings) ? body.settings : {};
const levelSubmitted = mode !== "confirm" && hasOwn(settings, "levelRestriction");
const levelRange = levelSubmitted ? levelGameExplicit(settings.levelRestriction) : null;
if (levelSubmitted && !levelRange) {
  const err = Object.assign({}, msg, { statusCode: 400,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    payload: { error: "Укажите обе границы уровня от 1 до 7.", details: { code: "LEVEL_RULE_INVALID" } } });
  return [null, err, null, null];
}`);
  source = replace(source, 'const invitedPhonesFromPayload = uniq([', `
if (mode !== "confirm" && expectedRevision === null && !levelSubmitted && !levelGameReadRule(settings)) {
  const err = Object.assign({}, msg, { statusCode: 400,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    payload: { error: "Укажите обе границы уровня.", details: { code: "LEVEL_RULE_INVALID" } } });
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
  source = replace(source, 'const responseMsg = Object.assign({}, msg, {', `
// Only a server-verified payment confirmation can resolve an anchor from storage.
const verifiedActor = toStr(msg._gamePaymentConfirmCtx?.clientId);
const storedGame = msg._gamePaymentConfirmCtx?.record;
const storedPaidStatus = storedGame?.tenantKey === tenantKey && storedGame.id === gameId
  && storedGame.revision === expectedRevision && storedGame.payment?.paid === true
  && ["PAID", "PAYED"].includes(storedGame.status) ? storedGame.status : null;
const originalRule = levelGameReadRule(settings);
if (mode === "confirm" && expectedRevision !== null && paymentVerification?.verified === true
  && paymentVerification.source === "viva_transaction_readback"
  && verifiedActor && verifiedActor === organizerNorm.id && originalRule
  && !hasOwn(settings, "levelAnchor") && Number.isFinite(startTs) && Number.isFinite(endTs)
  && vivaExerciseId === toStr(paymentVerification.exerciseId)
  && bookingIds.includes(toStr(paymentVerification.bookingId))) {
  dbMsg._levelCreatePublish = { tenantKey, actorClientId: verifiedActor, paymentRef,
    transactionId: toStr(paymentVerification.transactionId), exerciseId: vivaExerciseId,
    bookingId: toStr(paymentVerification.bookingId), stationId: studioId, roomId,
    startsAt: new Date(startTs).toISOString(), endsAt: new Date(endTs).toISOString(),
    levelRestriction: originalRule.rule, storedPaidStatus };
}
const responseMsg = Object.assign({}, msg, {`);
  return read('rule') + '\n' + source;
}

export function levelGameAnchorSecuritySource() {
  return [read('rule'), read('d04'), read('createAnchor')].join('\n');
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
    '  action: "create",\n  levelGameRange, levelGameTenant: readEnv("VIVA_TENANT_KEY"),\n  step: "token",');
  source = replace(source, '  operationId: toStr(msg.req?.query?.operationId) || paymentRef,',
    '  operationId: levelHeaderOperation || levelQueryOperation || paymentRef,');
  return read('rule') + '\n' + source;
}

export function patchLevelSplitJoinPrepare(source) {
  source = replace(source, '  action: "join",\n  step: "token",',
    '  action: "join",\n  levelGameRange: rows.length === 1 ? levelGameReadRule(game.settings) : null,'
    + '\n  levelGameJoinContext: rows.length === 1 ? levelGameStoredJoinContext(game) : null,'
    + '\n  levelGameTenant: toStr(game.tenantKey),\n  step: "token",');
  return [read('rule'), read('d04'), source].join('\n');
}

export function patchLevelSplitRouter(source) {
  source = replace(source, 'const buildBookingRequest = (ctx) => {',
    'const buildBookingRequest = (ctx) => {\n  if (ctx.action === "join") {'
    + '\n    const level = levelGameSplitGate(ctx, "join");\n    if (level) return level;\n  }');
  source = replace(source, '    const preflight = ctx.managedCreateBinding',
    '    if (!ctx.managedCreateReservation && !(ctx.lk1CreateBinding && typeof lk1CreateDispatchBound === "function")) {'
    + '\n      const level = levelGameSplitGate(ctx, "create");'
    + '\n      if (level) return level;\n    }\n    const preflight = ctx.managedCreateBinding');
  const hubAck = '      if (!lk1CreateDispatchBound(ctx)) return fail(409, "HUB CREATE requires durable confirmation");';
  if (source.includes('const lk1CreateDispatchBound =')) {
    source = replace(source, hubAck, hubAck
      + '\n      if (!levelGameCreateProofFresh(ctx, levelGameCreateTarget(ctx))) {'
      + '\n        return fail(202, "Допуск к созданию игры требует сверки.", { code: "HUB_CREATE_LEVEL_CONFIRMATION_PENDING" });'
      + '\n      }');
  }
  const next = 'const ctx = msg._splitCtx && typeof msg._splitCtx === "object" ? msg._splitCtx : null;';
  source = replace(source, next, next + '\nif (ctx && ["level_game_profile", "level_game_evaluate"].includes(ctx.step))'
    + ' return levelGameSplitRead(ctx);');
  if (source.includes('const paidJoinReadState =')) {
    source = replace(source, '    if (!paidJoinGameValid(ctx, game)) return paidJoinPending();',
      '    if (!paidJoinGameValid(ctx, game)) return paidJoinPending();'
      + '\n    ctx.levelGameRange = levelGameReadRule(game.settings);'
      + '\n    ctx.levelGameJoinContext = levelGameStoredJoinContext(game);'
      + '\n    ctx.levelGameTenant = toStr(game.tenantKey);'
      + '\n    delete ctx.levelGameProof;');
    source = replace(source, '    if (!claimed) return paidJoinPending();\n    ctx.step = "create_booking";',
      '    if (!claimed || !levelGameJoinProofFresh(ctx)) return paidJoinPending();\n    ctx.step = "create_booking";');
  }
  return [read('rule'), read('d04'), read('createAnchor'), read('split'), source].join('\n');
}

export function patchLevelHubCreateAnchor(source) {
  if (!source.includes('if (ctx.step === "lk1_create_attempt_saved")')) return source;
  const insert = '  const record = { _id: ctx.operationKey, tenantKey: ctx.tenantKey, actorClientId: ctx.actorClientId,';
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
    + '    if (!levelGameCreateAdmissionFresh(ctx.levelCreateAdmission)) return lk1Stop(ctx, "LK1_CREATE_LEVEL_ADMISSION_NOT_OWNED");\n'
    + '    ctx.lk1.createAttemptedAt = now.toISOString();');
  const prepared = '    if (operation.state === "PREPARED") return preparePreaccept(ctx);';
  source = replace(source, prepared, '    if (operation.state === "PREPARED") {\n'
    + '      if (ctx.lk1BeforeCreate === true) {\n'
    + '        ctx.levelCreateAdmission = levelGameRecoverHubCreateAdmission(ctx, msg._splitCtx, operation.levelCreateAdmission);\n'
    + '        if (!ctx.levelCreateAdmission) return lk1Stop(ctx, "LK1_CREATE_LEVEL_ADMISSION_NOT_OWNED");\n'
    + '      }\n'
    + '      return preparePreaccept(ctx);\n'
    + '    }');
  const claimQuery = '      "lk1.createAttemptedAt": { $exists: false },';
  source = replace(source, claimQuery, claimQuery + '\n      levelCreateAdmission: ctx.levelCreateAdmission,');
  return [read('rule'), read('d04'), read('createAnchor'), source].join('\n');
}
