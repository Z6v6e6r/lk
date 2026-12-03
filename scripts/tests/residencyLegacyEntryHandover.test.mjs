import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../../src/residency/residencyPurchase.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const module = { exports: {} };
new Function('module', 'exports', compiled)(module, module.exports);
const { residencyLegacyEntryHandover, isResidencyPurchaseRoute } = module.exports;

test('legacy residency link hands over to the single /sub_hab entry', () => {
  assert.equal(residencyLegacyEntryHandover('/lk_new', '?buyResidency=1'), '/sub_hab');
  assert.equal(residencyLegacyEntryHandover('/lk_new', '?buyResidency=1&utm_source=tg&utm_campaign=resident'),
    '/sub_hab?utm_source=tg&utm_campaign=resident');
});

test('the handover never runs on the approved entry, on a bank return or on another purchase marker', () => {
  assert.equal(residencyLegacyEntryHandover('/sub_hab', '?buyResidency=1'), null);
  assert.equal(residencyLegacyEntryHandover('/sub_hab/', '?buyResidency=1'), null);
  assert.equal(residencyLegacyEntryHandover('/lk_new', '?phCheckoutReturn=residency'), null);
  assert.equal(residencyLegacyEntryHandover('/lk_new', '?buyResidency=lifecycle'), null);
  assert.equal(residencyLegacyEntryHandover('/lk_new', '?buyResidency=1&phCheckoutReturn=residency'), null);
  assert.equal(isResidencyPurchaseRoute('?buyResidency=1'), true);
  assert.equal(isResidencyPurchaseRoute('?buyResidency=1&phCheckoutReturn=residency'), false);
});
