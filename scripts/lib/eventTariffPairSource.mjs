import { cheaperEventTariffIndex } from '../../src/utils/eventTariffPair.mjs';

// The pinned historical routers remain reproducible. Change only the input to
// their single-product guard, after the exact URL and completeness checks.
// Invalid pairs stay intact and reach the original ambiguous-tariff refusal.
export function applyEventTariffPair(source, role) {
  const preview = role === 'preview';
  if (!preview && role !== 'booking') throw new Error('Unknown event tariff role');
  const start = preview ? "if (ctx.step === 'groupTariff') {" : 'if (ctx.step === "lk1_event_tariff") {';
  const read = preview ? 'canonical.extractItems(msg.payload)' : 'extractItems(msg.payload)';
  const declaration = '  const rows = ' + read + ';';
  const guard = preview ? '  if (rows.length !== 1 || !canonical.isObj(rows[0])) {'
    : '  if (rows.length !== 1 || !isObj(rows[0])) return lk1Stop(ctx, "LK1_EVENT_TARIFF_AMBIGUOUS");';
  const field = source.indexOf(declaration, source.indexOf(start));
  const check = source.indexOf(guard, field);
  if (source.split(start).length !== 2 || field < 0 || check < 0 || source.split(guard).length !== 2
    || source.includes('cheaperEventTariffIndex')) throw new Error('Event tariff pair anchor drift');
  const scoped = preview ? 'eventRoute' : 'ctx.caller === "http" && ctx.action === "book"'
    + ' && ["group_training", "tournament"].includes(resolveCategory(exercise))';
  const select = [
    '  if (rows.length === 2 && !msg.error && Number(msg.statusCode) === 200 && ' + scoped + ') {',
    '    const index = (' + cheaperEventTariffIndex.toString() + ')(rows, ctx.exerciseId, msg.payload);',
    '    if (index >= 0) rows = [rows[index]];',
    '  }',
    '',
  ].join('\n');
  return source.slice(0, field) + '  let rows = ' + read + ';'
    + source.slice(field + declaration.length, check) + select + source.slice(check);
}
