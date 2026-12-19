import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const read = (path) => fs.readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
function load(path, deps = {}) {
  const source = read(path).replaceAll('import.meta.env', '({})');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const exports = {};
  new Function('exports', 'require', compiled)(exports, (id) => {
    if (id in deps) return deps[id];
    if (id === 'react/jsx-runtime') return require(id);
    throw Error(`Unmocked dependency: ${id}`);
  });
  return exports;
}

const FIELD_IDS = {
  vivaPadelLevel: '9018d922-6427-41a6-9ac0-4a2c0440eb8a',
  lkPadelLevel: 'f9790818-25fd-4b73-a781-79c02720727d',
  lkPadelLevelNumeric: 'eabfe27b-3f72-4496-9185-1a2ec6e6465e',
  tournamentsAccess: 'e17a32f3-65f7-47c5-bda1-33d79932c884',
};
const profileLevel = load('utils/profileLevel.ts', {
  './customFields': { CUSTOM_FIELD_IDS: FIELD_IDS, getLetterGrade: () => 'C' },
});

const rated = { clientId: 'player-1', source: 'CUP_CANONICAL', status: 'RATED', ratingNumeric: 3.2, rating: 'C' };
const profile = {
  id: 'player-1',
  customFields: [
    { id: FIELD_IDS.vivaPadelLevel, value: ['D'] },
    { id: FIELD_IDS.lkPadelLevel, value: ['D'] },
    { id: FIELD_IDS.lkPadelLevelNumeric, value: ['1.5'] },
    { id: FIELD_IDS.tournamentsAccess, value: ['проводит турниры'] },
  ],
};

test('a valid CUP rating replaces the retired Viva level fields on the profile', () => {
  const level = profileLevel.cupProfileLevelFromResponse('player-1', { ok: true, items: [rated] }, 200);
  assert.equal(level.status, 'RATED');
  assert.equal(level.ratingNumeric, 3.2);
  const merged = profileLevel.withCupProfileLevel(profile, level);
  assert.equal(merged.level.source, 'CUP_CANONICAL');
  assert.equal(merged.level.ratingNumeric, 3.2);
  const levelFields = merged.customFields.filter((field) => [FIELD_IDS.lkPadelLevel, FIELD_IDS.lkPadelLevelNumeric].includes(field.id));
  assert.equal(levelFields.find((field) => field.id === FIELD_IDS.lkPadelLevel)?.value[0], 'C');
  assert.equal(levelFields.find((field) => field.id === FIELD_IDS.lkPadelLevelNumeric)?.value[0], '3.2');
  assert.equal(merged.customFields.some((field) => field.id === FIELD_IDS.vivaPadelLevel), false);
  assert.equal(merged.customFields.find((field) => field.id === FIELD_IDS.tournamentsAccess)?.value[0], 'проводит турниры');
});

test('missing, conflicting or foreign CUP snapshots never leave the Viva level displayed', () => {
  for (const [status, payload, expected] of [
    [409, { ok: false }, 'CONFLICT'],
    [200, { ok: true, items: [] }, 'UNAVAILABLE'],
    [200, { ok: true, items: [rated] }, 'UNAVAILABLE'],
    [200, { ok: true, items: [{ ...rated, ratingNumeric: 7.5 }] }, 'UNAVAILABLE'],
  ]) {
    const level = profileLevel.cupProfileLevelFromResponse('another-player', payload, status);
    const merged = profileLevel.withCupProfileLevel(profile, level);
    assert.equal(merged.level.status, expected);
    assert.equal(merged.customFields.some((field) => field.id === FIELD_IDS.lkPadelLevel), false);
    assert.equal(merged.customFields.some((field) => field.id === FIELD_IDS.lkPadelLevelNumeric), false);
  }
});

test('a confirmed unrated CUP identity is preserved without a fabricated grade', () => {
  const level = profileLevel.cupProfileLevelFromResponse('player-1', { ok: true, items: [{ clientId: 'player-1', source: 'CUP_CANONICAL', status: 'UNRATED', ratingNumeric: null, rating: null }] }, 200);
  assert.equal(level.status, 'UNRATED');
  const merged = profileLevel.withCupProfileLevel(profile, level);
  assert.equal(merged.customFields.some((field) => field.id === FIELD_IDS.lkPadelLevel), false);
});

test('apiFetchProfile attaches the CUP level for ordinary profile reads and updates never write the retired fields', () => {
  const source = read('utils/apiClient.ts');
  assert.match(source, /if \(!CLUB_ON_SITE_BOOKING\) return attachCupProfileLevel\(profile, signal\);/);
  const attach = source.slice(source.indexOf('async function attachCupProfileLevel'), source.indexOf('export async function apiFetchProfile'));
  assert.match(attach, /\/lk\/games\/ratings\/me/);
  assert.match(attach, /withCupProfileLevel\(result\.data, level\)/);
  const admission = source.slice(source.indexOf('export async function apiFetchAdmissionProfile'), source.indexOf('export async function apiUpdateProfile'));
  assert.match(admission, /if \(!CLUB_ON_SITE_BOOKING\) return result;/);
  const update = source.slice(source.indexOf('export async function apiUpdateProfile'), source.indexOf('export async function apiSaveVivaRegistrationName'));
  assert.match(update, /RETIRED_PROFILE_LEVEL_FIELD_IDS/);
  assert.match(update, /JSON\.stringify\(safeData\)/);
});
