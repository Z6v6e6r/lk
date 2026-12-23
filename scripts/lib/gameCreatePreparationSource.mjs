import fs from 'node:fs';
import crypto from 'node:crypto';
import { extractSubscriptionPricePreviewSource } from './subscriptionPricePreviewSources.mjs';
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const extract = (path, root) =>
  extractSubscriptionPricePreviewSource({
    source: read(path),
    label: 'CREATE exact service table',
    roots: [root],
  }).source;
// Reuse declarations, never execute the enclosing Node-RED router or consult global cache.
const canonical = extract('nodered_lk1_hub_nodes/gateway_hooks.js', 'lk1CourtMasterServices');
const evaluate = (source, root) => new Function(source + '\nreturn ' + root + ';')();
const table = evaluate(canonical, 'lk1CourtMasterServices');
const preview = evaluate(
  extract('nodered_subscription_price_preview_nodes/router.js', 'lk1CourtMasterServices'),
  'lk1CourtMasterServices',
);
const onboarding = evaluate(
  extract('nodered_onboarding_nodes/fn_onboarding_stations.js', 'serviceByStation'),
  'serviceByStation',
);
const stable = (t) =>
  JSON.stringify(
    Object.keys(t)
      .sort()
      .map((station) => [station, t[station].masterServiceId, t[station].subServiceId]),
  );
// The private LK2 selector remains fixed at eight. LK1 has two additional
// reviewed multi-format stations which this single-subservice selector cannot
// represent; their hourly subservices live in the onboarding catalogue.
const zavidovo = '35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9';
const lyubertsy = '0ee051b1-53e2-443f-941c-9168e7b22245';
const lyubertsyHourlySubServices = [
  '69bbd3fd-9360-450d-8275-6d8fdc5768e7',
  'a9407bf2-1494-447a-afd0-707203f42ca3',
];
export function matchesLk1Catalog(catalog) {
  const opening = catalog?.[zavidovo];
  const multiFormat = catalog?.[lyubertsy];
  return Object.keys(catalog || {}).length === 10 && !Object.hasOwn(table, zavidovo)
    && !Object.hasOwn(table, lyubertsy)
    && opening?.masterServiceId === '26c3e2b0-0269-4404-9a42-037d5d218a2b'
    && opening.preferredSubServiceId === '24e07dde-f232-4a5a-a030-24813b1b81f7'
    && JSON.stringify(opening.subServiceIds) ===
      JSON.stringify(['24e07dde-f232-4a5a-a030-24813b1b81f7', '2618226d-2478-4b4a-9018-631416c7c66e'])
    && multiFormat?.masterServiceId === 'fc65ba81-6fab-404f-996a-3046a661503e'
    && multiFormat.preferredSubServiceId === lyubertsyHourlySubServices[0]
    && JSON.stringify(multiFormat.subServiceIds) === JSON.stringify(lyubertsyHourlySubServices)
    && Object.keys(table).every(id => Object.hasOwn(catalog, id));
}
if (
  Object.keys(table).length !== 8 ||
  stable(table) !== stable(preview) ||
  !matchesLk1Catalog(onboarding) ||
  Object.keys(table).some(
    (id) =>
      onboarding[id]?.masterServiceId !== table[id].masterServiceId ||
      JSON.stringify(onboarding[id].subServiceIds) !== JSON.stringify([table[id].subServiceId]),
  )
)
  throw new Error('CREATE_SERVICE_TABLE_PARITY_INVALID');
export const gameCreateSelectorSha256 =
  'sha256:' + crypto.createHash('sha256').update(stable(table)).digest('hex');
export const gameCreateServiceTable = Object.freeze(structuredClone(table));
export const gameCreatePreparationSource = (name) =>
  [
    read('nodered_booked_operation_receiver_nodes/_booked_operation_delegation_prelude.js'),
    read('nodered_game_create_preparation_nodes/_game_create_preparation_contract.js'),
    ...(name === 'router'
      ? [canonical, `const gcSelectorRevision=${JSON.stringify(gameCreateSelectorSha256)};`]
      : []),
    read('nodered_game_create_preparation_nodes/fn_game_create_preparation_' + name + '.js'),
  ].join('\n');
