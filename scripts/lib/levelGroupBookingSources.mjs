import fs from 'node:fs';
import { extractSubscriptionPricePreviewSource } from './subscriptionPricePreviewSources.mjs';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const eligibility = () => read('../nodered_level_group_nodes/eligibility.js');
const managed = () => read('../nodered_level_group_nodes/managed.js');
const checkout = () => read('../nodered_level_group_nodes/checkout.js');

function replace(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('LEVEL group booking source anchor drift: ' + anchor);
  return source.replace(anchor, () => replacement);
}

export function levelGroupCheckoutSource(original, managedSource = null) {
  if (original.includes('levelGroupBegin(')) throw new Error('LEVEL group checkout already composed');
  let source = original;
  let categorySource = '';
  if (managedSource !== null) {
    const category = extractSubscriptionPricePreviewSource({ source: managedSource,
      label: 'LEVEL group checkout owner classification', roots: ['resolveCategory'] });
    categorySource = `const levelGroupResolveCategory = (() => {\n${category.source}\nreturn resolveCategory;\n})();`;
    source = replace(source, "['one-time', 'client-one-time'].includes(body.source)",
      "['one-time', 'client-one-time', 'subscription'].includes(body.source)");
    source = replace(source, "const action = body.action || 'checkout';",
      "const action = body.action || 'checkout';\n"
      + "  if (!levelGroupLocalReady(envTenantForLevel())) return trialFinish(503, 'LEVEL_GROUP_CHECKOUT_DISABLED');\n"
      + "  if (Object.keys(body).some(key => !['action', 'exerciseId', 'productId', 'source', 'promoCode'].includes(key)))"
      + " return trialFinish(400, 'LEVEL_GROUP_CHECKOUT_REQUEST_INVALID');");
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
    '...levelGroupReturnUrls(ctx.exerciseId)');
    source = replace(source, "  return trialHttp(ctx, 'checkout_exercise',\n"
      + '    `${levelGroupVivaOrigin()}/end-user/api/v1/${ctx.tenantKey}/exercises/${encodeURIComponent(ctx.exerciseId)}`);\n}\n'
      + "if (ctx.step === 'checkout_exercise') {",
    "  return levelGroupReadExistingBookings(ctx);\n}\n"
      + "if (ctx.step === 'level_group_existing_bookings') return levelGroupExistingBookingResult(ctx);\n"
      + "if (ctx.step === 'checkout_exercise') {");
  }
  source = replace(source, "'checkout_exercise_recheck') {",
    "'checkout_exercise_recheck') {\n"
    + "  return levelGroupCheckoutRecheck(ctx);\n}\n"
    + "if (ctx.step === 'level_group_checkout_evaluate') return levelGroupCheckoutResult(ctx);\n"
    + "function levelGroupCheckoutRecheck(ctx) {");
  source = replace(source, '  // _id uniqueness is the concurrency boundary. No lease can reopen an attempt.',
    "  const config = levelGroupConfig();\n"
    + "  if (!config) return levelGroupCheckoutFailure(levelGroupUnavailable());\n"
    + "  if (config.mode === 'off') return levelGroupCheckoutInsert(ctx);\n"
    + "  return levelGroupCheckoutEvaluate(ctx, msg.payload, 'checkout');\n}\n"
    + "function levelGroupCheckoutInsert(ctx) {\n"
    + '  // _id uniqueness is the concurrency boundary. No lease can reopen an attempt.');
  source = replace(source, "state: 'ATTEMPTING', evidence:",
    "state: 'ATTEMPTING', ...(ctx.levelGroupAdmission ? { levelAdmission: ctx.levelGroupAdmission } : {}), evidence:");
  return [eligibility(), ...(categorySource ? [categorySource] : []), checkout(), source].join('\n');
}

export function patchLevelManagedBookingSource(original) {
  if (original.includes('levelGroupBegin(')) throw new Error('LEVEL group booking already composed');
  let source = replace(original, 'const emit = (index, value = msg) => {',
    eligibility() + '\n' + managed() + '\nconst emit = (index, value = msg) => {\n'
    + '  const levelGate = levelGroupManagedEffect(index, value);\n'
    + '  if (levelGate) return levelGate;');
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
