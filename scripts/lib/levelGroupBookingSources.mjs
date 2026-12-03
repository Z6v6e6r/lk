import fs from 'node:fs';
import { extractSubscriptionPricePreviewSource } from './subscriptionPricePreviewSources.mjs';
import { readSplitCreateBusinessSource } from './splitCreateTiming.mjs';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const eligibility = () => read('../nodered_level_group_nodes/eligibility.js');
const managed = () => read('../nodered_level_group_nodes/managed.js');
const checkout = () => read('../nodered_level_group_nodes/checkout.js');
const rebook = () => read('../nodered_level_group_nodes/rebook.js');

function replace(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('LEVEL group booking source anchor drift: ' + anchor);
  return source.replace(anchor, () => replacement);
}

export function levelGroupCheckoutSource(original, managedSource = null) {
  if (original.includes('levelGroupBegin(')) throw new Error('LEVEL group checkout already composed');
  let source = replace(original, "if (ctx.step === 'checkout_profile') {",
    "if (ctx.step === 'checkout_profile') {\n"
    + '  const profileUrl = `https://api.vivacrm.ru/end-user/api/v1/${ctx.tenantKey}/profile`;\n'
    + "  if (!msg.error && msg.statusCode === 401 && msg.method === 'GET' && msg.url === profileUrl\n"
    + "    && (msg.responseUrl === undefined || msg.responseUrl === profileUrl)\n"
    + "    && msg.followRedirects === false && msg.maxRedirects === 0) {\n"
    + "    return trialFinish(401, 'TRIAL_CHECKOUT_AUTH_REQUIRED');\n  }");
  let categorySource = '';
  const checkoutSource = checkout();
  if (managedSource !== null) {
    const category = extractSubscriptionPricePreviewSource({ source: readSplitCreateBusinessSource(managedSource),
      label: 'LEVEL group checkout owner classification', roots: ['resolveCategory'] });
    categorySource = `const levelGroupResolveCategory = (() => {\n${category.source}\nreturn resolveCategory;\n})();`;
    source = replace(source, "['one-time', 'client-one-time'].includes(body.source)",
      "['one-time', 'client-one-time', 'subscription'].includes(body.source)");
    source = replace(source, "const action = body.action || 'checkout';",
      "const action = body.action || 'checkout';\n"
      + "  if (!levelGroupWriterReady(envTenantForLevel())) return trialFinish(503, 'LEVEL_GROUP_CHECKOUT_DISABLED');\n"
      + "  if (Object.keys(body).some(key => !['action', 'exerciseId', 'productId', 'source', 'promoCode', 'returnAuthMode'].includes(key))\n"
      + "    || (body.returnAuthMode !== undefined && !['viva', 'legacy'].includes(body.returnAuthMode)))"
      + " return trialFinish(400, 'LEVEL_GROUP_CHECKOUT_REQUEST_INVALID');");
    source = replace(source, '    promoCode: body.promoCode || null };',
      "    promoCode: body.promoCode || null, returnAuthMode: body.returnAuthMode || 'viva' };");
    source = replace(source, '&& exercise.id === ctx.exerciseId && isTrialGroupExercise(exercise)',
      '&& exercise.id === ctx.exerciseId && levelGroupOrdinaryTarget(exercise, ctx.exerciseId)');
    source = replace(source, 'ctx.checkoutPolicy = trialReadPolicy();\n  const gated = trialBeginGate(ctx, exercise, \'checkout\');\n  return gated || trialCheckoutContinue(ctx);',
      "if (ctx.action === 'check') return levelGroupCheckoutCheck(ctx, exercise);\n"
      + "  if (isTrialGroupExercise(exercise)) return trialFinish(409, 'LEVEL_GROUP_USE_TRIAL_WRITER');\n"
      + "  return trialCheckoutContinue(ctx);");
    source = source.replaceAll('products/one-times?exerciseId=', "products/${ctx.source === 'subscription' ? 'subscriptions' : 'one-times'}?exerciseId=");
    source = source.replaceAll('= trialReadPolicy()', '= levelGroupOrdinaryPolicy()')
      .replaceAll('JSON.stringify(trialReadPolicy())', 'JSON.stringify(levelGroupOrdinaryPolicy())');
    source = source.replaceAll('https://api.vivacrm.ru', '${levelGroupVivaOrigin()}');
    source = replace(source, "const offered = Array.isArray(msg.payload) ? msg.payload : msg.payload?.content;",
      "const offered = Array.isArray(msg.payload) ? msg.payload : msg.payload?.content ?? msg.payload?.items ?? msg.payload?.data;");
    source = replace(source, "products.filter(row => row?.id === ctx.productId)",
      "products.map(row => levelGroupOffer(row, ctx.source)).filter(row => row?.id === ctx.productId)");
    source = replace(source, "current.filter(row => row?.id === ctx.productId)",
      "current.map(row => levelGroupOffer(row, ctx.source)).filter(row => row?.id === ctx.productId)");
    source = replace(source, "const supported = ['SERVICE', 'INSTANT_SUB_SERVICE', 'ADVANCE_SUB_SERVICE', 'FULL_PAYMENT_SERVICE'];",
      "const supported = ctx.source === 'subscription' ? ['SUBSCRIPTION']"
      + " : ['SERVICE', 'INSTANT_SUB_SERVICE', 'ADVANCE_SUB_SERVICE', 'FULL_PAYMENT_SERVICE'];");
    source = replace(source, "name: product.name, type: types[0], count: 1,",
      "name: product.name, type: types[0], count: 1, ...levelGroupSubscriptionFields(product, ctx.source),");
    source = replace(source, 'successUrl: `https://padlhub.ru/group?exerciseId=${encodeURIComponent(ctx.exerciseId)}`,\n'
      + '  failUrl: `https://padlhub.ru/group?exerciseId=${encodeURIComponent(ctx.exerciseId)}`',
    '...levelGroupReturnUrls(ctx.exercise, ctx.returnAuthMode)');
    source = replace(source, "  return trialHttp(ctx, 'checkout_exercise',\n"
      + '    `${levelGroupVivaOrigin()}/end-user/api/v1/${ctx.tenantKey}/exercises/${encodeURIComponent(ctx.exerciseId)}`);\n}\n'
      + "if (ctx.step === 'checkout_exercise') {",
    "  return levelGroupReadExistingBookings(ctx);\n}\n"
      + "if (ctx.step === 'level_group_existing_bookings') return levelGroupExistingBookingResult(ctx);\n"
      + "if (ctx.step === 'checkout_exercise') {");
    source = replace(source, '    if (saved.fingerprint !== ctx.fingerprint)',
      '    const rebook = levelGroupReplayOrRebook(ctx, saved);\n'
      + '    if (rebook) return rebook;\n'
      + '    if (saved.fingerprint !== ctx.fingerprint)');
    source = replace(source, "if (ctx.step === 'checkout_find_legacy') {",
      "if (ctx.step === 'level_group_rebook_evidence') return levelGroupRebookEvidence(ctx);\n"
      + "if (ctx.step === 'level_group_rebook_history') return levelGroupReadRebookHistory(ctx);\n"
      + "if (ctx.step === 'checkout_find_legacy') {");
    source = replace(source, "  return trialCheckoutMongo(ctx, 'checkout_find_legacy', 1,",
      "  if (ctx.levelGroupRebook) return trialCheckoutPending();\n"
      + "  return trialCheckoutMongo(ctx, 'checkout_find_legacy', 1,");
    source = replace(source, "if (ctx.step === 'checkout_insert') {\n  if (msg.error",
      "if (['checkout_insert', 'level_group_rebook_cas'].includes(ctx.step)) {\n"
      + "  if (ctx.step === 'level_group_rebook_cas') {\n"
      + "    if (msg.error || !levelGroupRebookAck()) return trialCheckoutFind(ctx);\n"
      + "    if (!levelGroupRebookMayDispatch(ctx)) return trialCheckoutPending();\n"
      + "  } else if (msg.error");
    source = replace(source, '  const transactionId = msg.payload?.id ?? msg.payload?.transactionId;\n',
      '  const transactionId = msg.payload?.id ?? msg.payload?.transactionId;\n'
      + '  if (ctx.levelGroupRebook && msg.statusCode >= 200 && msg.statusCode < 300\n'
      + '    && !levelGroupRebookTransactionIsNew(ctx, transactionId)) return trialCheckoutPending();\n');
    source = replace(source, "generation: 1, revision: 1 }, { $set: { state: ctx.postOutcome, transactionId: ctx.transactionId,\n"
      + "      revision: 2, updatedAt:",
      "operationId: ctx.operationId, generation: ctx.levelGroupRebook?.newGeneration ?? 1,\n"
      + "    revision: ctx.levelGroupRebook?.newRevision ?? 1 }, { $set: { state: ctx.postOutcome, transactionId: ctx.transactionId,\n"
      + "      revision: (ctx.levelGroupRebook?.newRevision ?? 1) + 1, updatedAt:");
  }
  source = replace(source, "'checkout_exercise_recheck') {",
    "'checkout_exercise_recheck') {\n"
    + "  return levelGroupCheckoutRecheck(ctx);\n}\n"
    + "if (ctx.step === 'level_group_checkout_evaluate') return levelGroupCheckoutResult(ctx);\n"
    + "function levelGroupCheckoutRecheck(ctx) {");
  source = replace(source, '  // _id uniqueness is the concurrency boundary. No lease can reopen an attempt.',
    "  const config = levelGroupConfig();\n"
    + "  if (!config && levelGroupMode() !== 'shadow') return levelGroupCheckoutFailure(levelGroupUnavailable());\n"
    + "  if (config?.mode === 'off') return levelGroupCheckoutInsert(ctx);\n"
    + "  return levelGroupCheckoutEvaluate(ctx, msg.payload, 'checkout');\n}\n"
    + "function levelGroupCheckoutInsert(ctx) {\n"
    + '  // _id uniqueness is the concurrency boundary. No lease can reopen an attempt.');
  source = replace(source, "state: 'ATTEMPTING', evidence:",
    "state: 'ATTEMPTING', ...(ctx.levelGroupAdmission ? { levelAdmission: ctx.levelGroupAdmission } : {}), evidence:");
  if (managedSource !== null) source = replace(source, 'function levelGroupCheckoutInsert(ctx) {',
    'function levelGroupCheckoutInsert(ctx) {\n  if (ctx.levelGroupRebook) return levelGroupRebookCas(ctx);');
  return [eligibility(), ...(categorySource ? [categorySource, rebook()] : []), checkoutSource, source].join('\n');
}

export function patchLevelManagedBookingSource(original) {
  if (original.includes('levelGroupBegin(')) throw new Error('LEVEL group booking already composed');
  let source = replace(original, 'const emit = (index, value = msg) => {',
    eligibility() + '\n' + managed() + '\nconst emit = (index, value = msg, levelObserved = false) => {\n'
    + '  if (!levelObserved) {\n'
    + '    const levelGate = levelGroupManagedEffect(index, value);\n'
    + '    if (levelGate) return levelGate;\n'
    + '  }');
  const context = 'const ctx = isObj(msg._subscriptionBooking) ? msg._subscriptionBooking : null;';
  source = replace(source, context, context + '\nlevelGroupManagedObserveTarget(ctx);');
  source = replace(source, 'if (ctx.managedCreateBinding !== undefined) {',
    'const levelContinuation = levelGroupManagedContinue(ctx);\n'
    + 'if (levelContinuation) return levelContinuation;\n\n'
    + 'if (ctx.managedCreateBinding !== undefined) {');
  const recheck = '  const nextStudioId = toStr(exercise?.studio?.id || exercise?.studioId);\n'
    + '  const managedIdentityMatches = previousManagedEnforcement.enabled !== true || (';
  source = replace(source, recheck, '  const categoryChange = levelGroupPreacceptedCategoryChange(ctx, nextCategory);\n'
    + '  if (categoryChange) return categoryChange;\n' + recheck);
  if (source.includes('const trainingOutput = (ctx, index) => {')) {
    source = replace(source, "    const userPrefix = VIVA_API_BASE + '/end-user/api/';",
      "    if (levelGroupPrivateReadAllowed(ctx) && trainingLease(ctx)) return null;\n"
      + "    const userPrefix = VIVA_API_BASE + '/end-user/api/';");
  }
  return source;
}
