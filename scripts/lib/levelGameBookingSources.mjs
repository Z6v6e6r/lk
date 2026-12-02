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
  return read('rule') + '\n' + source;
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
  return [read('rule'), read('d04'), read('split'), source].join('\n');
}
