// Exact reversible edits for the two subscription routers. Historical composers
// must see their original inputs and must never discard unrelated source changes.
const edits = [
  ['nodered_lk1_hub_nodes/gateway.js',
    'const lk1Quote = (ctx, exercise, owned) => {',
    `const isNewYearTournament = (exercise) => exerciseDirectionId(exercise) === 7583
  || Number(exercise?.vivaDirectionId) === 7583
  || managedExternalEventTypeId(exercise) === "viva:direction:7583:type:839";
const lk1Quote = (ctx, exercise, owned) => {`],
  ['nodered_lk1_hub_nodes/gateway.js',
    '  if (exerciseDirectionId(exercise) === 7108) return',
    `  if (isNewYearTournament(exercise)) return { code: "NEW_YEAR_TOURNAMENT_SUBSCRIPTION_UNAVAILABLE" };
  if (exerciseDirectionId(exercise) === 7108) return`],
  ['nodered_lk1_hub_nodes/gateway_hooks.js',
    'if (exerciseDirectionId(exercise) === 7108) {',
    `if (isNewYearTournament(exercise)) {
  return finishError(ctx, 409, "На новогодний турнир доступна только разовая оплата без скидок.", {
    code: "NEW_YEAR_TOURNAMENT_SUBSCRIPTION_UNAVAILABLE",
  });
}
if (exerciseDirectionId(exercise) === 7108) {`],
  ['nodered_subscription_booking_nodes/fn_subscription_booking_router.js',
    '  if (directionId === 7108) {',
    `  if (directionId === 7583 || Number(exercise?.vivaDirectionId) === 7583
    || managedExternalEventTypeId(exercise) === "viva:direction:7583:type:839") {
    return prepareFailedUpdate(ctx, 409, "На новогодний турнир доступна только разовая оплата без скидок.", "NEW_YEAR_TOURNAMENT_SUBSCRIPTION_UNAVAILABLE");
  }
  if (directionId === 7108) {`],
  ['nodered_subscription_price_preview_nodes/router.js',
    '  if (canonical.isSpanishTrainingExercise(exercise) || previewDirectionId(canonical, exercise) === 7108) {',
    `  if (canonical.isSpanishTrainingExercise(exercise) || [7108, 7583].includes(previewDirectionId(canonical, exercise))
    || Number(exercise?.vivaDirectionId) === 7583
    || canonical.managedExternalEventTypeId(exercise) === 'viva:direction:7583:type:839') {`],
];
function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw Error('New Year tournament guard anchor drift');
  return source.replace(before, () => after);
}

export function beforeNewYearTournament(source, file) {
  for (const [path, before, after] of edits) {
    if (path === file && source.includes(after)) source = replaceOnce(source, after, before);
  }
  return source;
}

export function applyNewYearTournament(source, router) {
  if (!['booking', 'preview'].includes(router)) throw Error('Unknown subscription router');
  for (const [path, before, after] of edits) {
    if (path.includes('price_preview') !== (router === 'preview')) continue;
    if (source.includes(after)) throw Error('New Year tournament guard already installed');
    source = replaceOnce(source, before, after);
  }
  return source;
}
