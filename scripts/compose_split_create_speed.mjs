import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { verifyWorkspace } from './verify_nodered_source_origin.mjs';
import { startCreateReads, receiveCreateReads, createReadBinding, takeCreateRead, reuseCreateList, recallAdvisory, consumeActive } from './lib/splitCreateReads.mjs';
import { cardStorage, createCardIntent, projectCreateCard } from './lib/splitCreateCard.mjs';

export const sourceHash = '6461249185ce72cce9c60999a465e50c040871c375373cdf97c29d29eb62ea4d';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const ids = { split: '8f7bd5b482fe9763', booking: 'lk_subscription_booking_router_20260804',
  product: 'lk_subscription_product_router_20260907', read: 'lk_split_create_result_handler_20261113',
  normalize: 'e656cff36a8cd210', card: 'lk_create_card_v1', write: 'lk_create_card_insert_v1',
  find: 'lk_create_card_find_v1', errors: 'lk_create_card_catch_v1' };

function edit(node, from, to) {
  if (node.func.split(from).length !== 2) throw Error('CREATE anchor drift: ' + node.id + ' ' + from.slice(0, 40));
  node.func = node.func.replace(from, () => to);
}
function parallel(node) {
  node.func = [createReadBinding, startCreateReads, receiveCreateReads, takeCreateRead,
    'if (!receiveCreateReads(msg, Date.now(), node)) return null;', node.func].join('\n');
}

function accelerateReads(split, booking, product) {
  parallel(split);
  parallel(booking);
  // Two independent catalogue GETs. Price and both original checks remain ordered.
  edit(split, '  ctx.step = "ordinary_price_studios";\n  return endUserRequest(',
    '  ctx.step = "ordinary_price_studios";\n  const output = endUserRequest(');
  const catalogEnd = '\n};\n\nconst startOrdinarySubServiceVerification =';
  edit(split, catalogEnd, `
  if (ctx.action === "create" && ctx.paymentMode === "subscription") {
    const query = buildQuery([["studioId", ctx.studioId], ["showAll", "true"]]);
    output[0] = startCreateReads(msg, END_USER_API + "/products/master-services/"
      + encodeURIComponent(masterServiceId) + "/subServices?" + query, splitCreateTimingCrypto.randomUUID(), Date.now());
  }
  return output;` + catalogEnd);
  edit(split, '  return startOrdinarySubServiceVerification(ctx);',
    '  if (!takeCreateRead(msg)) return startOrdinarySubServiceVerification(ctx);\n  ctx.step = "ordinary_price_subservices";');

  // Never reuse either the advisory quote or a partial list for the actual
  // create admission, the final ownership check or any non-CREATE action.
  edit(product, '  ctx.subscription = row;\n  ctx.purchaseDate = row.purchaseDate;', `  ctx.subscription = row;
  ctx.purchaseDate = row.purchaseDate;
  const booking = msg._subscriptionBooking;
  if (ctx.caller === 'booking' && booking?.caller === 'split_create_readonly_preflight'
    && booking.managedAction === 'CREATE_GAME' && msg.req && !msg.error
    && rows.every(item => item && typeof item === 'object' && !Array.isArray(item)
      && (item === row || ![item.id, item.uuid, item.subscriptionId, item.clientSubscriptionId, item.clientSubId,
        item.clientSubscription?.id, item.clientSubscription?.clientSubscriptionId, item.clientSub?.id]
          .some(v => String(v ?? '').trim().toLowerCase() === ctx.subscriptionId.toLowerCase())))) {
    Object.defineProperty(msg.req, "_lkCreateList", { configurable: true, value: { request: msg._msgid, actor: ctx.actorClientId, tenant: ctx.tenantKey,
      operation: booking.operationId, selected: ctx.subscriptionId, row, at: Date.now() } });
  }`);
  booking.func = recallAdvisory + '\n' + reuseCreateList + '\n' + booking.func;
  edit(booking, `  ctx.step = 'lk1_profile_continue';\n}`, `  ctx.step = 'lk1_profile_continue';
  if (msg.req?._lkCreateList) {
    const proof = msg.req._lkCreateList;
    if (reuseCreateList(msg.req, ctx, Date.now(), msg) && !ctx.lk1TariffProof) {
      Object.defineProperty(msg.req, '_lkAdvisory', { configurable: true, value: {
        _lkCreateList: proof, identity: ctx.lk1ProductIdentity, target: JSON.stringify(ctx.prospectiveTarget),
        auth: ctx.authHeader } });
    }
  }
}`);
  const resume = 'if (ctx.step === "lk1_profile_continue") {';
  edit(booking, resume, 'if (ctx.step === "lk1_profile_continue") recallAdvisory(msg, ctx, Date.now());\n' + resume);
  const active = '  return prepareUserGet(ctx, "active_bookings", `/end-user/api/v2/${ctx.tenantKey}/bookings?size=1000`);';
  const after = '\n}\n\nif (ctx.step === "lk1_create_attempt_saved")';
  // Overlap two independent reads only after authentication and product
  // resolution. A failed operation lookup still cannot enter admission.
  booking.func = consumeActive + '\n' + booking.func;
  const before = '    return prepareUserGet(ctx, "prospective_subscriptions", "/end-user/api/v1/" + ctx.tenantKey + "/subscriptions?includeFinished=true&size=1000");';
  edit(booking, before, `    const reads = ` + before.trim().slice(7) + `
    if (ctx.managedAction === "CREATE_GAME" && reads[0] === msg && identityBound(ctx)
      && !residencyIdentity(ctx)) {
      reads[0] = startCreateReads(msg, VIVA_API_BASE + "/end-user/api/v2/" + ctx.tenantKey
        + "/bookings?size=1000", splitCreateTimingCrypto.randomUUID(), Date.now());
    }
    return reads;`);
  edit(booking, active + after, '  if (!consumeActive(msg, ctx, Date.now())) ' + active.trim() + after);
}

function bindCard(booking, split, read, normalizer) {
  booking.func = createCardIntent + '\n' + booking.func;
  const actor = '  ctx.actorPhone = normalizePhone(profile?.phone || profile?.phoneNumber || profile?.mobile);';
  edit(booking, actor, actor + `
  if (ctx.lk1BeforeCreate && msg.req?.body?.createCard?.version === 1) {
    const field = id => Array.isArray(profile?.customFields)
      ? profile.customFields.find(row => row?.id === id)?.value?.[0] : null;
    const grade = toStr(field('f9790818-25fd-4b73-a781-79c02720727d'));
    const numeric = parseFloat(String(field('eabfe27b-3f72-4496-9185-1a2ec6e6465e')).replace(',', '.'));
    const grades = [['A',5.5],['B+',4.7],['B',4],['C+',3.5],['C',3],['D+',2],['D',1]];
    const defaults = { D: 2, 'D+': 2.5, C: 3, 'C+': 3.5, B: 4.2, 'B+': 5, A: 6 };
    ctx.cardProfile = { name: [profile.firstName, profile.lastName].filter(Boolean).join(" ") || "Организатор",
      photo: toStr(profile.photo), rating: grade || grades.find(([,min]) => numeric >= min)?.[0] || null,
      ratingNumeric: Number.isFinite(numeric) ? numeric : (Object.hasOwn(defaults, grade) ? defaults[grade] : null) };
  }`);
  const insert = '  if (ctx.lk1DailyVisitRetry) {\n    const replacement = { ...record };';
  edit(booking, insert, `  if (record.createReceipt && msg.req?.body?.createCard?.version === 1) {
    const card = createCardIntent(msg, ctx, decision, splitCreateTimingCrypto.randomUUID());
    if (card) {
      record.createReceipt.card = card;
      record.createReceipt.cardDigest = splitCreateTimingCrypto.createHash('sha256').update(JSON.stringify([
        ctx.tenantKey, ctx.actorClientId, ctx.operationId, record.createReceipt.paymentRef, card
      ])).digest('hex');
    }
  }
` + insert);
  const resume = '    const actualTarget = ctx.lk1.target;';
  edit(booking, resume, `    if (operation.createReceipt?.card) {
      const receipt = operation.createReceipt;
      if (receipt.paymentRef !== msg._splitCtx?.paymentRef || receipt.cardDigest !==
        splitCreateTimingCrypto.createHash('sha256').update(JSON.stringify([
          ctx.tenantKey, ctx.actorClientId, ctx.operationId, receipt.paymentRef, receipt.card
        ])).digest('hex')) return lk1Stop(ctx, 'LK1_CREATE_CARD_BINDING_CHANGED');
      ctx.cardReceipt = receipt;
    }
` + resume);
  // Duplicate CREATE must use the authenticated result reader, never a new
  // browser upsert with the second request's reference or presentation.
  const replay = '    ctx.confirmedBookingId = operation.bookingId;\n    if (ctx.caller === "split_create_readonly_preflight") {';
  edit(booking, replay, replay + `
      if (operation.createReceipt?.card) return lk1Stop(ctx, "LK1_CREATE_CARD_READ_REQUIRED");`);
  const finish = '  delete msg._subscriptionBooking;\n  return [null, msg, msg];';
  split.func = projectCreateCard + '\n' + split.func;
  edit(split, finish, `  if (subscription.cardReceipt?.card) {
    const body = projectCreateCard(ctx, subscription, msg.payload, new Date().toISOString());
    if (!body) return fail(202, 'LK1 CREATE card binding unavailable');
    // Reuse only the pinned normalizer; its mutable legacy write and response
    // outputs are deliberately discarded.
    const normalized = (function normalize(msg) {
${normalizer.func}
    })({ payload: body });
    const write = normalized?.[0];
    const record = write?._recordForResponse;
    if (record) record.resultRosterSnapshot = write.payload.$set.resultRosterSnapshot;
    if (!record || record.id !== body.id || record.status !== 'PAID' || !Number.isFinite(record.booking.startTs) || !Number.isFinite(record.booking.endTs)) return fail(202, 'LK1 CREATE card unavailable');
    return [null, null, null, null, null, { req: msg.req, res: msg.res,
      _createCard: { step: 'insert', record, result: msg.payload } }];
  }
` + finish);
  split.outputs++;
  split.wires.push([ids.card]);

  const reply = "  if (next.effect.kind === 'reply') return response(next.effect.status, next.effect.body);";
  edit(read, reply, `  if (next.effect.kind === 'reply' && next.effect.status === 200 && ctx?.state?.op?.createReceipt?.card) {
    const op = ctx.state.op, receipt = op.createReceipt, result = next.effect.body;
    const digest = splitCreateTimingCrypto.createHash('sha256').update(JSON.stringify([
      op.tenantKey, op.actorClientId, op.operationId, receipt.paymentRef, receipt.card
    ])).digest('hex');
    const record = { id: receipt.card.id, tenantKey: op.tenantKey, organizer: { id: op.actorClientId },
      settings: receipt.card.settings,
      booking: { studioId: result.studioId, roomId: result.roomId, timeFromIso: result.fromTime, timeToIso: result.toTime },
      metadata: { createDigest: receipt.cardDigest, splitPayment: { clientSubscriptionId: op.clientSubscriptionId,
        directionId: result.directionId, exerciseTypeId: result.exerciseTypeId,
        shareCount: op.lk1.createPayload.maxClientsCount, shareAmountMinor: result.shareAmountMinor } } };
    if (!record.id || !record.settings || digest !== receipt.cardDigest || result.toPayMinor !== 0) return response(202, { state: 'PENDING_CONFIRMATION' });
    response(202, null);
    return [null, null, null, { req: msg.req, res: msg.res,
      _createCard: { step: 'lookup', record, result, headers: msg.headers } }];
  }
` + reply);
  read.libs = [...(read.libs || []), { var: 'splitCreateTimingCrypto', module: 'crypto' }];
  read.outputs++;
  read.wires.push([ids.card]);
}

export function composeCreateSpeed(bytes) {
  if (sha(bytes) !== sourceHash) throw Error('CREATE source drift');
  const graph = JSON.parse(bytes);
  const find = id => graph.find(n => n.id === id);
  const split = find(ids.split), booking = find(ids.booking), read = find(ids.read);
  accelerateReads(split, booking, find(ids.product));
  bindCard(booking, split, read, find(ids.normalize));
  const z = split.z;
  const store = { id: ids.card, z, type: 'function', name: 'Persist confirmed split game once',
    func: `return (${cardStorage})(msg);`, outputs: 4, libs: [], initialize: '', finalize: '', timeout: 0,
    x: 1680, y: 4600, wires: [[ids.write], [ids.find], [split.wires[1][0]], ['9756d9125563753f']] };
  const writer = find('5eaf4c087c0cc668');
  const mongo = (id, name, operation, y) => ({ ...writer, id, name, operation, x: 2020, y, wires: [[ids.card]] });
  graph.push(store, mongo(ids.write, 'Insert confirmed game only', 'updateOne', 4560),
    mongo(ids.find, 'Verify confirmed game', 'find', 4640),
    { id: ids.errors, type: 'catch', z, name: 'Game storage outcome unknown', scope: [ids.write, ids.find],
      uncaught: false, x: 1380, y: 4680, wires: [[ids.card]] });
  if (new Set(graph.map(n => n.id)).size !== graph.length) throw Error('CREATE id collision');
  return graph;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { workspace, sourcePath } = verifyWorkspace(process.argv[2]);
  const output = path.join(workspace, 'create-speed.candidate.json');
  const graph = composeCreateSpeed(readFileSync(sourcePath));
  writeFileSync(output, JSON.stringify(graph, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}
