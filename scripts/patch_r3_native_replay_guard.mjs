import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const sha = value => createHash('sha256').update(value).digest('hex');
const baselineSha = '8f894b63894e35137e91310b34b04e11136ea83c2d5b4e872f13f85caf897c48';
const functions = [
  ['9878400d518ebcbd', '93c774347413a50d66d7f87a422c6600b7786fab788ebe92bb4cf7dc80b1f733', 'history'],
  ['7c280001a0c1e015', '849565becf0fafd76f59156080c9117f241cfcdbf33d7b01383d68ce3f403ad3', 'authorize'],
  ['lk_split_leave_operation_start_build_20260801', '913479ab801a29e24ffdcf8b63e810d962f63ffd8974439042149c9434dfa3fa', 'start'],
  ['lk_split_leave_operation_route_20260801', '9d6f5ca31f4c69cbdd48967581ad5c254eb5577e0d957578698d811d11531f4d', 'resume'],
  ['lk_split_leave_operation_claim_build_20260801', 'a0f74b5bb2f48a221eadb9bb374f81e847e7790bb3bbef22361dc123fc6f55ea', 'claim'],
  ['lk_split_leave_retry_select_20260801', '722454267652e29a8fe3d12119a64c671fd785ba77ca6181701135f3881ff86d', 'retry'],
  ['lk_split_leave_operation_viva_build_20260801', '13334154370b0fd1934d0b4943c3e90446c7700ee2ac8f42f393e9ca8718a8cd', 'confirmed'],
  ['lk_split_leave_game_update_build_20260801', '656b273e17bb82ea83121e51a2a870bd082d8bd45f8ca1864ea8e2792f6eb02b', 'roster'],
  ['lk_split_leave_daily_limit_find_build_20260811', '5e4da059c5cb8e4f700fa1c3d351bd120021ead70c2f153b50b947f7ed183f42', 'dailyLimit'],
  ['e0d7883bc1a9fa8c', 'c35d0d3c92e85cacd8b2eed3cb71a1f18adad31943571b923080677593824f21', 'nativePatch'],
  ['0485dea01865b2dd', '355db4a4ea94e4fab1ff5918842eeb891e4bca0f4b9e0e6a3f8a080b6b8692c7', 'serializer'],
  ['e25b0c4fe29e60e3', '355db4a4ea94e4fab1ff5918842eeb891e4bca0f4b9e0e6a3f8a080b6b8692c7', 'serializer'],
  ['d44d0fcf9250927f', '6456ce747d8533e27996b693621f85c0cd7264153c010bb5e000421f16f904be', 'serializer'],
  ['6dae8dedc6817798', '6456ce747d8533e27996b693621f85c0cd7264153c010bb5e000421f16f904be', 'serializer'],
];

function replaceOnce(body, anchor, replacement) {
  assert.equal(body.split(anchor).length, 2, 'Expected one function-source anchor');
  return body.replace(anchor, () => replacement);
}

const historyCapture = `    if (!strictHistoryPage(msg.payload, usesEndUser(ctx) ? 1000 : 200)) {
      return fail(ctx, 422, "VIVA_UNVERIFIED", "История записей Viva неполная или неоднозначная");
    }
    if (exactHistoryRows.length > 0) {
      // A provider cancellation binds actor and exercise. A protected operation
      // receipt must bind it to a membership generation before it can fence JOIN.
      return fail(ctx, 202, "RETRY_REQUIRED", "Отменённая запись требует сверки с исходной операцией");
    }
`;

const strictHistoryPage = `const strictHistoryPage = (payload, limit) => {
  if (!completeBookingPage(payload, limit)) return false;
  const page = isObj(payload?.data) ? payload.data : payload;
  if (!Array.isArray(page) && [page.content, page.items, page.data].filter(Array.isArray).length !== 1) return false;
  if (page !== payload && [payload.content, payload.items].some(Array.isArray)) return false;
  const rows = responseRows(payload);
  const agrees = (id, values) => Boolean(id) && values.filter(value => value != null)
    .every(value => normalizeId(value) === id);
  return new Set(rows.map(rowBookingId)).size === rows.length && rows.every(row =>
    (!isCancelled(row) || ([row.isCancelled, row.cancelled, row.canceled].every(value => value == null || value === true)
      && [row.bookingStatus, row.status, row.state].every(value => value == null || /^(?:CANCELLED|CANCELED)$/i.test(String(value)))))
    && agrees(rowBookingId(row), [row.id, row.bookingId, row.uuid])
    && agrees(rowClientId(row), [row.client?.id, row.clientId, row.playerId, row.userId])
    && agrees(rowExerciseId(row), [row.exercise?.id, row.exercise?.uuid, row.exerciseId, row.vivaExerciseId, row.timetable?.exerciseId])
  );
};
`;

const bindingHelpers = `const nativeHistoryOperationId = ctx =>
  \`self-leave:\${ctx.gameId}:\${ctx.actorClientId}:\${ctx.membershipVersion}\`;
const nativeHistoryContext = ctx => ctx?.mode === "SELF" && !ctx.managedSelfLeaveOwner
  && !ctx.monetarySelfLeave && ctx.actorClientId && ctx.actorClientId === ctx.targetClientId
  && ctx.gameId && ctx.exerciseId && ctx.membershipVersion
  && ctx.operationId === nativeHistoryOperationId(ctx);
const nativeHistoryBindingMatches = (ctx, binding, bookingIds) => Boolean(
  nativeHistoryContext(ctx) && binding?.version === 1 && binding.gameId === ctx.gameId
  && binding.actorClientId === ctx.actorClientId && binding.exerciseId === ctx.exerciseId
  && binding.membershipVersion === ctx.membershipVersion && Array.isArray(bookingIds)
  && bookingIds.length === 1 && typeof binding.bookingId === "string" && binding.bookingId.trim()
  && bookingIds[0] === binding.bookingId && Number.isFinite(Date.parse(binding.observedAt))
);
`;

const observeActiveBinding = `    if (nativeHistoryContext(ctx) && ctx.nativeHistoryLookupComplete === true) {
      if (!strictHistoryPage(msg.payload, usesEndUser(ctx) ? 1000 : 200)
        || exactExerciseRows.length !== 1 || discoveredBookingIds.length !== 1
        || rowClientId(exactExerciseRows[0]) !== targetClientId
        || asArray(ctx.game?.canonicalRosterClosedBookingIds).includes(rowBookingId(exactExerciseRows[0]))) {
        return fail(ctx, 422, "VIVA_UNVERIFIED", "Не удалось однозначно связать активную запись Viva");
      }
      ctx.nativeHistoryBinding = { version: 1, gameId: ctx.gameId, actorClientId: ctx.actorClientId,
        exerciseId: ctx.exerciseId, membershipVersion: ctx.membershipVersion,
        bookingId: discoveredBookingIds[0], observedAt: new Date().toISOString() };
    }
`;

const resumeHistoryBinding = `if (ctx?.step === "find_native_history_binding" && !msg.error
  && Array.isArray(msg.payload) && rows.length === 0 && nativeHistoryContext(ctx)) {
  ctx.nativeHistoryLookupComplete = true;
  ctx.step = "start_verify_active";
  msg.payload = undefined;
  return [msg, null, null, null];
}
if (ctx?.step === "find_native_history_binding" && !msg.error && rows.length === 1
  && nativeHistoryContext(ctx) && operation?.nativeHistoryBinding === undefined && operation.state === "STARTED"
  && !operation.managedSelfLeaveOwner && !operation.monetarySelfLeave && operation.mode === "SELF"
  && operation.gameId === ctx.gameId && operation.exerciseId === ctx.exerciseId
  && operation.actorClientId === ctx.actorClientId && operation.targetClientId === ctx.targetClientId
  && operation.membershipVersion === ctx.membershipVersion && operation.operationId === ctx.operationId
  && operation._id === \`\${ctx.gameId}:\${ctx.operationId}\` && operation.vivaTargetMode === "BOOKINGS"
  && Array.isArray(operation.bookingIds) && operation.bookingIds.length === 1
  && typeof operation.bookingIds[0] === "string" && operation.bookingIds[0].trim()) {
  // An older STARTED operation can resume its known active booking. It cannot grant history authority.
  ctx.legacyNativeBookingId = operation.bookingIds[0];
  ctx.step = "start_verify_active";
  msg.payload = undefined;
  return [msg, null, null, null];
}
if (ctx?.step === "find_native_history_binding" || (operation?.nativeHistoryBinding && !ctx?.localAlreadyApplied)) {
  const binding = operation?.nativeHistoryBinding;
  if (msg.error || rows.length !== 1 || !nativeHistoryBindingMatches(ctx, binding, operation?.bookingIds)
    || operation.tenantKey !== "iSkq6G" || operation.mode !== "SELF"
    || operation.gameId !== ctx.gameId || operation.exerciseId !== ctx.exerciseId
    || operation.actorClientId !== ctx.actorClientId || operation.targetClientId !== ctx.targetClientId
    || operation.membershipVersion !== ctx.membershipVersion || operation.operationId !== ctx.operationId
    || operation._id !== \`\${ctx.gameId}:\${ctx.operationId}\` || operation.vivaTargetMode !== "BOOKINGS"
    || operation.managedSelfLeaveOwner || operation.monetarySelfLeave
    || (ctx.nativeHistoryBinding && ctx.nativeHistoryBinding.bookingId !== binding.bookingId)) {
    return respond(202, "RETRY_REQUIRED", "Исходная привязка записи Viva не подтверждена");
  }
  if (operation.state === "STARTED" && operation.claimToken !== ctx.claimToken
    && (!Number.isFinite(Date.parse(operation.claimLeaseUntil)) || Date.parse(operation.claimLeaseUntil) > Date.now())) {
    return respond(202, "IN_PROGRESS", "Выход уже выполняется");
  }
  ctx.nativeHistoryBinding = binding;
  ctx.preOperationDiscovery = false;
  ctx.needsBookingDiscovery = false;
}
`;

const nativePatchFence = `const closedBookingIds = new Set(asArray(privateGame?.canonicalRosterClosedBookingIds));
if (closedBookingIds.size) {
  const activeRefs = rows => new Set(asArray(rows)
    .filter(row => isObj(row) && !/CANCEL|DECLIN|FAIL|ERROR|EXPIRE|REFUND|REJECT|VOID|CLOSE|ARCHIVE|LEFT|REMOV|RELEASE/i.test(String(row.status || "")))
    .flatMap(row => {
      const identity = toStr(row.clientId || row.playerId || row.userId || row.id)
        || String(normPhone(row.phoneNorm || row.phone) || "");
      return [...asArray(row.bookingIds), row.bookingId, row.vivaBookingId]
        .map(value => toStr(value)?.toLowerCase())
        .filter(id => id && closedBookingIds.has(id))
        .map(id => JSON.stringify([identity, id]));
    }));
  const introducesClosedReference = (rows, previous) => {
    const existing = activeRefs(previous);
    return Array.from(activeRefs(rows)).some(reference => !existing.has(reference));
  };
  if (introducesClosedReference(body.participants, privateGame.participants)
    || introducesClosedReference(body.waitlist, privateGame.waitlist)
    || introducesClosedReference(body.metadata?.splitPayment?.payments, privateGame.metadata?.splitPayment?.payments)) {
    msg.statusCode = 409;
    msg.headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
    msg.payload = { code: "GAME_ROSTER_BOOKING_CLOSED", error: "Запись уже закрыта. Обновите игру." };
    return [null, msg, null, null];
  }
}

`;

export function applyHistoryChange(body, role) {
  switch (role) {
    case 'history': {
      const activeAnchor = '    ctx.localOnlyNoBooking = true;';
      const historyLocator = '    ctx.discoveredHistoryBookingIds = Array.from(new Set(\n      exactHistoryRows.map((row) => toStr(row?.id || row?.bookingId || row?.uuid)).filter(Boolean),\n    ));\n';
      const bookingIdAnchor = 'const rowBookingId = (row) => normalizeId(row?.id || row?.bookingId || row?.uuid);';
      body = replaceOnce(body, bookingIdAnchor, strictHistoryPage + bookingIdAnchor);
      body = replaceOnce(body, 'const ctx = isObj(msg._splitLeaveCtx)', bindingHelpers + 'const ctx = isObj(msg._splitLeaveCtx)');
      body = replaceOnce(body, '    if (discoveredBookingIds.length > 0) {', `    if (ctx.legacyNativeBookingId && (!strictHistoryPage(msg.payload, usesEndUser(ctx) ? 1000 : 200)
      || exactExerciseRows.length !== 1 || discoveredBookingIds.length !== 1
      || rowBookingId(exactExerciseRows[0]) !== normalizeId(ctx.legacyNativeBookingId)
      || rowClientId(exactExerciseRows[0]) !== targetClientId)) {
      return fail(ctx, 202, "RETRY_REQUIRED", "Исходную запись Viva нужно подтвердить повторно");
    }
    if (discoveredBookingIds.length > 0) {\n` + observeActiveBinding);
      const activeDiscovery = '  if ((ctx.mode === "SELF" || ctx.organizerBookingDiscovery) && bookingIds.size === 0) {';
      body = replaceOnce(body, activeDiscovery, `  if (ctx.nativeHistoryBinding && (!nativeHistoryBindingMatches(ctx, ctx.nativeHistoryBinding, ctx.initialBookingIds)
    || !strictHistoryPage(msg.payload, usesEndUser(ctx) ? 1000 : 200)
    || activeRows.some(row => {
      const isBound = rowBookingId(row) === normalizeId(ctx.nativeHistoryBinding.bookingId);
      const isTarget = rowClientId(row) === targetClientId && rowExerciseId(row) === exerciseId;
      return isBound !== isTarget;
    }))) {
    return fail(ctx, 422, "VIVA_UNVERIFIED", "Активные записи противоречат исходной привязке Viva");
  }
${activeDiscovery}`);
      body = replaceOnce(body, '  const missing = asArray(ctx.initialBookingIds).filter((bookingId) => {', `  if (ctx.nativeHistoryBinding) {
    const binding = ctx.nativeHistoryBinding;
    const boundRows = rows.filter(row => rowBookingId(row) === normalizeId(binding.bookingId));
    if (!nativeHistoryBindingMatches(ctx, binding, ctx.initialBookingIds)
      || !strictHistoryPage(msg.payload, usesEndUser(ctx) ? 1000 : 200) || boundRows.length !== 1
      || !isCancelled(boundRows[0]) || rowClientId(boundRows[0]) !== normalizeId(binding.actorClientId)
      || rowExerciseId(boundRows[0]) !== normalizeId(binding.exerciseId)
      || rows.some(row => rowClientId(row) === normalizeId(binding.actorClientId)
        && rowExerciseId(row) === normalizeId(binding.exerciseId) && !isCancelled(row))) {
      return fail(ctx, 422, "VIVA_UNVERIFIED", "История Viva не подтверждает отмену исходной записи");
    }
  }
  const missing = asArray(ctx.initialBookingIds).filter((bookingId) => {`);
      body = replaceOnce(body, activeAnchor,
        '    if (!strictHistoryPage(msg.payload, usesEndUser(ctx) ? 1000 : 200)) {\n'
        + '      return fail(ctx, 422, "VIVA_UNVERIFIED", "Список активных записей Viva неполный");\n'
        + '    }\n' + activeAnchor);
      return replaceOnce(body, historyLocator, historyCapture);
    }
    case 'authorize':
      return replaceOnce(body, 'if (!previouslyApplied && ctx.needsBookingDiscovery) return [null, null, null, msg];', `if (!previouslyApplied && ctx.needsBookingDiscovery && mode === "SELF" && targetActive
  && !targetIsOrganizer && canonicalMembershipVersion && ctx.actorClientId === ctx.targetClientId) {
  ctx.step = "find_native_history_binding";
  msg.payload = [{ _id: \`\${ctx.gameId}:\${ctx.operationId}\` }, { readConcern: { level: "majority" }, limit: 2 }];
  return [null, null, null, null, msg];
}
if (!previouslyApplied && ctx.needsBookingDiscovery) return [null, null, null, msg];`);
    case 'start':
      body = replaceOnce(body, 'const nowIso =', bindingHelpers + `if (ctx.nativeHistoryBinding && !nativeHistoryBindingMatches(ctx, ctx.nativeHistoryBinding, bookingIds)) {
  msg.statusCode = 409;
  msg.payload = { ok: false, state: "CONFLICT", message: "Исходная привязка записи Viva не подтверждена" };
  return [null, msg];
}
const nowIso =`);
      body = replaceOnce(body, '      bookingIds,', `      ...(ctx.nativeHistoryBinding ? { tenantKey: "iSkq6G", nativeHistoryBinding: ctx.nativeHistoryBinding } : {}),
      bookingIds,`);
      return replaceOnce(body, '  { upsert: true },', '  { upsert: true, ...(ctx.nativeHistoryBinding ? { writeConcern: { w: "majority", j: true } } : {}) },');
    case 'resume':
      body = replaceOnce(body, 'if (!ctx || !operation)', bindingHelpers + resumeHistoryBinding + 'if (!ctx || !operation)');
      return replaceOnce(body, 'ctx.foregroundReclaim = true;', 'ctx.foregroundReclaim = !ctx.nativeHistoryBinding;');
    case 'claim':
      body = replaceOnce(body, 'if (ctx.foregroundReclaim !== true)', `if (ctx.nativeHistoryBinding) Object.assign(claimFilter, {
  tenantKey: "iSkq6G", nativeHistoryBinding: ctx.nativeHistoryBinding, mode: "SELF",
  gameId: ctx.gameId, exerciseId: ctx.exerciseId, operationId: ctx.operationId,
  actorClientId: ctx.actorClientId, targetClientId: ctx.targetClientId,
  membershipVersion: ctx.membershipVersion, bookingIds: ctx.initialBookingIds,
});
if (ctx.foregroundReclaim !== true)`);
      return replaceOnce(body, '  {},\n];', '  ctx.nativeHistoryBinding ? { writeConcern: { w: "majority", j: true } } : {},\n];');
    case 'retry':
      return replaceOnce(body, '  membershipVersion: operation.membershipVersion || null,',
        '  membershipVersion: operation.membershipVersion || null,\n  nativeHistoryBinding: operation.nativeHistoryBinding || null,');
    case 'confirmed':
      body = replaceOnce(body, '}, update, {}];',
        '}, update, ctx.vivaVerification === "active_absent_history_cancelled" && ctx.initialBookingIds?.length\n'
        + '  ? { writeConcern: { w: "majority", j: true } } : {}];');
      return replaceOnce(body, '  _id: ctx.operationKey,', `  _id: ctx.operationKey,
  ...(ctx.nativeHistoryBinding ? { nativeHistoryBinding: ctx.nativeHistoryBinding,
    actorClientId: ctx.actorClientId, exerciseId: ctx.exerciseId, gameId: ctx.gameId,
    membershipVersion: ctx.membershipVersion, bookingIds: ctx.initialBookingIds } : {}),`);
    case 'roster':
      return replaceOnce(body, 'msg.payload = [query, update, {}];',
        'msg.payload = [query, update, closedBookingIds.length ? { writeConcern: { w: "majority", j: true } } : {}];');
    case 'dailyLimit':
      return replaceOnce(body, 'ctx.localReconciliation ||', 'ctx.localReconciliation || ctx.vivaTargetMode === "NONE" ||');
    case 'nativePatch':
      return replaceOnce(body, 'const reqPathRaw =', nativePatchFence + 'const reqPathRaw =');
    case 'serializer': {
      const anchor = '      if (isPhoneField(key)) return;';
      return replaceOnce(body, anchor,
        '      if (key === "canonicalRosterClosedBookingIds" || isPhoneField(key)) return;');
    }
    default:
      throw new Error('Unsupported R3 function role');
  }
}

export function composeHistoryProof(bytes) {
  assert.equal(sha(bytes), baselineSha, 'R3 private preimage drifted');
  const graph = JSON.parse(bytes);
  const byId = new Map(graph.map(node => [node.id, node]));
  assert.equal(graph.length, 5825);
  assert.equal(byId.size, graph.length);
  const changes = functions.map(([id, before, role]) => {
    const node = byId.get(id);
    assert.equal(node?.type, 'function');
    assert.equal(sha(node.func), before);
    node.func = applyHistoryChange(node.func, role);
    new Function('msg', 'global', 'node', 'env', node.func);
    return { id, before, after: sha(node.func) };
  });
  const result = JSON.stringify(graph, null, 2) + '\n';
  return { result, changes, sha256: sha(result) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2);
  assert.ok(input && output, 'Pass the exact private R3 graph and a new private output path');
  const { result, changes, sha256 } = composeHistoryProof(readFileSync(input));
  writeFileSync(output, result, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ kind: 'R3_NATIVE_REPLAY_GUARD_REHEARSAL', installable: false, baselineSha, sha256, changes }, null, 2));
}
