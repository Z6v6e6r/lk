import { JOIN_CHANGED, newSplitJoinError } from '../../src/components/games/splitJoinPayment.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
const require = createRequire(import.meta.url);
const read = path => fs.readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
function load(path, deps = {}) {
  const source = read(path).replaceAll('import.meta.env', '({})');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  new Function('exports', 'require', 'Image', compiled)(exports, id => {
    if (id in deps) return deps[id];
    if (id === 'react/jsx-runtime') return require(id);
    throw Error(`Unmocked dependency: ${id}`);
  }, class FixtureImage { set src(_value) { this.onload?.(); } });
  return exports;
}
const helpers = load('utils/levelAdmission.ts');
const { hasLevelRestriction, parseDeclaredLevel } = helpers;
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const unrated = { id: 'fixture-player', level: { status: 'UNRATED', source: 'CUP_CANONICAL', ratingNumeric: null, rating: null } };
const rated = { ...unrated, level: { status: 'RATED', source: 'CUP_CANONICAL', ratingNumeric: 3.25, rating: 'C' } };
const restricted = { settings: { minRating: 'C', maxRating: 'B+' } };

// Exercise real callbacks across rerenders, with effects flushed deterministically.
function hooks() {
  const slots = []; let index = 0; let effects = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const react = {
    useState(initial) { const i = index++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
    useRef(initial) { const i = index++; return slots[i] ??= { current: initial }; },
    useMemo(fn, deps) { const i = index++; if (!same(slots[i]?.deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    useEffect(fn, deps) { const i = index++; if (!same(slots[i]?.deps, deps)) effects.push(() => {
      slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() };
    }); },
  };
  return { react, render(fn) { index = 0; const value = fn(); const pending = effects; effects = []; pending.forEach(fn => fn()); return value; } };
}
function nodes(value) {
  if (!value || typeof value !== 'object') return [];
  return [value, ...[value.props?.children].flat(Infinity).flatMap(nodes)];
}
function text(value) {
  if (value == null || typeof value === 'boolean') return '';
  if (Array.isArray(value)) return value.map(text).join(' ');
  return typeof value === 'object' ? text(value.props?.children) : String(value);
}
function button(tree, label) { const found = nodes(tree).find(n => n.type === 'button' && text(n).trim() === label); assert.ok(found, label); return found.props; }
function gate(fetchProfile, scope) {
  const h = hooks(); let token = 'fixture-session'; let target = 'fixture-event';
  const { useLevelOnboardingGate } = load('components/onboarding/useLevelOnboardingGate.tsx', {
    react: h.react, '../../utils/apiClient': { apiFetchAdmissionProfile: fetchProfile },
    '../../utils/levelAdmission': helpers, '../../utils/authTokenStorage': { readAuthToken: () => token },
    '../UI/Modal': { Modal: 'modal' }, '../cabinet/OnboardingModal': { OnboardingModal: 'onboarding' },
  });
  const render = () => h.render(() => useLevelOnboardingGate(target, scope));
  render();
  return { render, setToken(value) { token = value; }, setTarget(value) { target = value; render(); } };
}

test('only explicit admission limits require onboarding, including skins, subdivisions and training titles', () => {
  for (const event of [restricted, { accessLevels: ['3.25'] }, { levelLabel: 'C1–B+4' },
    { raw: { skin: { accessLevels: ['C+'] } } }, { name: 'Тренировка, уровень D–D+' },
    { direction: { name: 'Групповая уровня C' } }, { settings: { maxRating: 4.2 } },
    { metadata: { ratingRangePrecise: { minGrade: 'C', minLevel: 2 } } }]) assert.equal(hasLevelRestriction(event), true, JSON.stringify(event));
  for (const event of [null, {}, { levelLabel: 'Любой уровень' }, { name: 'Без уровня' },
    { settings: { ratingGame: true } }, { params: { minRating: 1, maxRating: 7 } },
    { description: 'История: уровень C' }, { levelLabel: 'Уровень уточняется' }]) assert.equal(hasLevelRestriction(event), false, JSON.stringify(event));
  const cycle = {}; cycle.raw = cycle; assert.equal(hasLevelRestriction(cycle), false);
});
test('known level accepts the existing 1–7 precision and rejects partial or invented values', () => {
  for (const [value, expected] of [['1', 1], ['7', 7], [' 3,25 ', 3.25], ['4.12345', 4.12345]]) assert.equal(parseDeclaredLevel(value), expected);
  for (const value of ['', 'C', '3x', '3,', '0', '7.1', 'Infinity', '1e0', '3.123456']) assert.equal(parseDeclaredLevel(value), null);
});
test('unrestricted events do not request a level; restricted rated clients use fresh CUP data', async () => {
  let calls = 0;
  const g = gate(async () => { calls++; return { data: rated }; });
  assert.equal(await g.render().checkLevel({}), true); assert.equal(calls, 0);
  assert.equal(await g.render().checkLevel(restricted, rated.id), true); assert.equal(calls, 1);
  assert.equal(g.render().levelProfileRef.current, rated);
});
test('missing level prompts existing onboarding, with return to the selected event and no automatic booking', async () => {
  const g = gate(async () => ({ data: unrated }));
  assert.equal(await g.render().checkLevel(restricted, unrated.id), false);
  let dialog = g.render().levelOnboardingDialog;
  assert.match(text(dialog), /ограничение по уровню/);
  button(dialog, 'Пройти онбординг').onClick();
  dialog = g.render().levelOnboardingDialog;
  assert.equal(dialog.type, 'onboarding'); assert.equal(dialog.props.profile, unrated); assert.equal(dialog.props.returnToEvent, true);
  dialog.props.onClose(); assert.equal(g.render().levelOnboardingDialog, null);
});
test('failure, missing canonical metadata, invalid ratings or another actor never offer a first assignment', async () => {
  for (const result of [{ error: { status: 503 } }, { data: { id: unrated.id } },
    { data: { ...rated, id: 'different-player' } }, { data: { ...rated, level: { ...rated.level, ratingNumeric: null } } },
    { data: { ...unrated, level: { ...unrated.level, status: 'UNAVAILABLE' } } }]) {
    const g = gate(async () => result);
    assert.equal(await g.render().checkLevel(restricted, unrated.id), false);
    const dialog = g.render().levelOnboardingDialog;
    assert.match(dialog.props.title, /Не удалось/);
    assert.equal(nodes(dialog).some(n => text(n) === 'Пройти онбординг'), false);
  }
});
test('slow checks cannot continue a changed event/session; repeated clicks share no write', async () => {
  for (const change of ['target', 'session']) {
    const d = deferred(); let calls = 0;
    const g = gate(() => { calls++; return d.promise; });
    const pending = g.render().checkLevel(restricted, rated.id);
    assert.equal(await g.render().checkLevel(restricted, rated.id), false); assert.equal(calls, 1);
    if (change === 'target') g.setTarget('other-event'); else g.setToken('other-session');
    d.resolve({ data: rated }); assert.equal(await pending, false); assert.equal(g.render().levelOnboardingDialog, null);
  }
});
function onboarding(save, returnToEvent = true, club = false) {
  const h = hooks(); const calls = []; const events = [];
  const { OnboardingModal } = load('components/cabinet/OnboardingModal.tsx', {
    react: h.react, '../../utils/levelAdmission': helpers, '../../consts/api_config': { CLUB_ON_SITE_BOOKING: club },
    '../UI/Modal': { Modal: 'modal' }, '../../utils/apiClient': { apiSaveOnboardingLevel: async payload => { calls.push(payload); return save(payload); } },
    '../../utils/customFields': load('utils/customFields.ts', { '../services/player-rating/ledger.ts': load('services/player-rating/ledger.ts') }), '../../utils/lkAssetBaseUrls': { resolvePreferredLkAssetUrl: x => x },
    '../../utils/analytics': { identifyAnalyticsUser() {}, trackAnalyticsEvent() {}, trackClientError() {} },
    '../../utils/hashActions': { resolveHashActionTarget: () => null, retriggerHashAction() {} },
  });
  const render = () => h.render(() => OnboardingModal({ isOpen: true, profile: unrated, onClose() {}, gamesLink: '#', trainingLink: '#', tournamentsLink: '#', returnToEvent, onProfileUpdated: value => events.push(value) }));
  return { render, calls, events };
}
test('known-level path saves through existing onboarding contract and shows success only after canonical acknowledgement', async () => {
  const d = deferred(); const form = onboarding(() => d.promise);
  button(form.render(), 'Знаю свой уровень').onClick();
  const input = nodes(form.render()).find(n => n.type === 'input'); input.props.onChange({ target: { value: '3,25' } });
  const saving = button(form.render(), 'Сохранить уровень').onClick();
  assert.equal(form.calls.length, 1); assert.equal(form.calls[0].levelNumeric, '3,25000');
  assert.doesNotMatch(text(form.render()), /Готово!/); assert.equal(form.events.length, 0);
  d.resolve({ status: 200, data: { items: [{ clientId: unrated.id, ...rated.level }] } }); await saving;
  assert.match(text(form.render()), /Готово!/); assert.equal(form.events.length, 1);
  assert.equal(button(form.render(), 'Вернуться к записи').disabled, undefined);
});
test('ordinary cabinet accepts only one confirmed level for the current player, preserving club and event flows', async () => {
  const row = { clientId: unrated.id, ...rated.level };
  const submit = async result => {
    const form = onboarding(() => result, false);
    button(form.render(), 'Знаю свой уровень').onClick();
    nodes(form.render()).find(n => n.type === 'input').props.onChange({ target: { value: '3.25' } });
    await button(form.render(), 'Сохранить уровень').onClick();
    return form;
  };
  for (const result of [{ status: 204 }, { status: 200 }, { status: 409, data: { items: [row] } },
    ...[[row, row], [{ ...row, clientId: 'other' }], [{ ...row, status: 'CONFLICT' }],
      [{ ...row, ratingNumeric: '3.25' }], [{ ...row, rating: ' ' }], [{ ...row, source: 'other' }]]
      .map(items => ({ status: 200, data: { items } }))]) {
    const form = await submit(result);
    assert.deepEqual(form.events, []);
    assert.match(text(form.render()), /Не удалось сохранить/);
  }
  const busy = await submit({ status: 503, error: { raw: { error: 'LEVEL_ONBOARDING_BUSY' } } });
  assert.match(text(busy.render()), /Идёт пересчёт уровней/);
  assert.deepEqual(busy.events, []);
  assert.equal(nodes(busy.render()).find(n => n.type === 'input').props.value, '3.25');
  const unknown = await submit({ status: 503, error: { raw: { error: 'LEVEL_UNAVAILABLE' } } });
  assert.match(text(unknown.render()), /Не удалось сохранить/);
  const ok = await submit({ status: 200, data: { items: [row] } });
  assert.equal(ok.events.length, 1);
  assert.match(text(ok.render()), /Готово!/);
  const club = onboarding(() => ({ status: 204 }), false, true);
  assert.doesNotMatch(text(club.render()), /Знаю свой уровень/);
  assert.match(text(club.render()), /Меньше месяца/);
});

test('failed first assignment stays editable without a false completion', async () => {
  const form = onboarding(() => ({ status: 503, error: { message: 'unavailable' } }));
  button(form.render(), 'Знаю свой уровень').onClick();
  nodes(form.render()).find(n => n.type === 'input').props.onChange({ target: { value: '3.5' } });
  await button(form.render(), 'Сохранить уровень').onClick();
  assert.doesNotMatch(text(form.render()), /Готово!/); assert.match(text(form.render()), /Не удалось сохранить/); assert.equal(form.events.length, 0);
  assert.equal(button(form.render(), 'Сохранить уровень').disabled, false);
});

test('existing questionnaire still calculates and saves the same first branch', async () => {
  const form = onboarding(() => ({ status: 200, data: { items: [{ clientId: unrated.id, ...rated.level }] } }));
  button(form.render(), 'Определить по анкете').onClick();
  for (const [index, answer] of ['Меньше месяца', 'Нет', 'Попробовать новое', 'Обычно сложно дается', 'Сидеть и отдыхать'].entries()) {
    form.render();
    button(form.render(), answer).onClick();
    if (index < 4) button(form.render(), 'Далее').onClick();
    else await button(form.render(), 'Получить рейтинг').onClick();
  }
  assert.equal(form.calls.length, 1); assert.equal(form.calls[0].levelNumeric, '1,00000');
  assert.equal(form.calls[0].levelLetter, 'D'); assert.match(text(form.render()), /Готово!/);
});

function callback(path, name, dependencies) {
  dependencies = { groupStarted: false, groupKey: null, MATRIX_GROUP: false, MATRIX_TOURNAMENT: false, ownInvoiceHold: false,
    readAuthToken: () => 'fixture-session', ...dependencies };
  const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let arrow;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) arrow = node.initializer.arguments[0];
    ts.forEachChild(node, visit);
  }
  visit(source); assert.ok(arrow);
  const compiled = ts.transpileModule(`const callback = ${arrow.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function(...Object.keys(dependencies), compiled + '\nreturn callback;')(...Object.values(dependencies));
}
test('checkout replacement during level verification stops the training writer before the first write', async () => {

    const d = deferred(), requestRef = { current: 1 }; let writes = 0;
    const checkout = { profile: { ...unrated, phone: 'fixture' }, exercise: { id: 'fixture-event' } };
    const training = { id: 'fixture-event' };
    const dependencies = {
      admissionRef: { current: { detail: training } },
      subscriptionUsageShadowEnabled: false, selectedId: 'fixture-event', selectedExerciseId: 'fixture-event',
      actionLoading: false, isAuthenticated: true, isRestoringSession: false, checkout,
      discountPending: false, discountError: null, TRIAL_GROUP_CHECKOUT_ENABLED: false,
      detail: restricted, selectedTournament: restricted,
      registrationRequestIdRef: requestRef, checkoutRequestIdRef: requestRef,
      checkLevel: () => d.promise, readAuthToken: () => 'fixture-session',
      apiCreateTournamentVivaTransaction: () => { writes++; throw Error('stale checkout write'); },
    };
    const fn = callback('components/group-schedule/GroupSchedulePage.tsx', 'completeRegistration', dependencies);
    const pending = fn(training, checkout, {});
    requestRef.current += 1; d.resolve(true); await pending; assert.equal(writes, 0);
});

test('loading is visible, cancelling aborts the read, and its late result cannot hide a newer check', async () => {
  const first = deferred(), second = deferred(); let calls = 0; let firstSignal;
  const g = gate(signal => { calls++; if (calls === 1) { firstSignal = signal; return first.promise; } return second.promise; });
  const old = g.render().checkLevel(restricted, rated.id);
  const loading = g.render().levelOnboardingDialog;
  assert.equal(loading.props.title, 'Проверяем уровень');
  loading.props.onClose(); assert.equal(firstSignal.aborted, true); assert.equal(g.render().levelOnboardingDialog, null);
  const current = g.render().checkLevel(restricted, rated.id);
  first.resolve({ data: rated }); assert.equal(await old, false);
  assert.equal(g.render().levelOnboardingDialog.props.title, 'Проверяем уровень');
  second.resolve({ data: rated }); assert.equal(await current, true); assert.equal(g.render().levelOnboardingDialog, null);
});

test('allowed-level labels show exact event bounds, precise divisions and sparse access lists', () => {
  const label = helpers.getEventAllowedLevelLabel;
  assert.equal(label({ levelLabel: 'C–C+' }), 'C–C+');
  assert.equal(label({ levelLabel: 'C/A' }), 'C / A');
  assert.equal(label(restricted), 'C–B+');
  assert.equal(label({ settings: { minRating: 3.25, maxRating: 4 } }), '3,25–4');
  assert.equal(label({ settings: { minRating: 'C' } }), 'от C');
  assert.equal(label({ settings: { maxRating: 'B' } }), 'до B');
  assert.equal(label({ raw: { skin: { accessLevels: ['C', 'A', 'C'] } } }), 'C / A');
  assert.equal(label({ levelLabel: 'C–B', metadata: { ratingRangePrecise: { minGrade: 'C', minLevel: 2, maxGrade: 'B', maxLevel: 3 } } }), 'C2–B3');
  assert.equal(label({ metadata: { ratingRangePrecise: { minGrade: 'C', minLevel: 0, maxGrade: 'B', maxLevel: 4 } } }), 'C0–B4');
  assert.equal(label({ name: 'Тренировка, уровень D–D+' }), 'D–D+');
  for (const value of [{}, { levelLabel: 'Уровень уточняется' }, { params: { minRating: 1, maxRating: 7 } }]) assert.equal(label(value), null);
});
test('event information and the onboarding prompt display the same allowed level', async () => {
  const { EventAllowedLevel } = load('components/UI/EventAllowedLevel.tsx', { '../../utils/levelAdmission': helpers });
  assert.match(text(EventAllowedLevel({ event: restricted })), /Допустимый уровень:\s*C–B\+/);
  assert.equal(EventAllowedLevel({ event: {} }), null);
  const g = gate(async () => ({ data: unrated }));
  await g.render().checkLevel(restricted, unrated.id);
  assert.match(text(g.render().levelOnboardingDialog), /Допустимый уровень:\s*C–B\+/);
});


test('fast training offers cannot bypass missing, late or changed level requirements', async () => {
  for (const source of ['loading', 'summary', 'detail', 'exercise', 'replaced']) {
    const training = { id: 'fixture-event', raw: source === 'detail' ? { minRating: 3 } : {} };
    const exercise = { id: training.id, settings: source === 'exercise' ? { minRating: 3 } : {} };
    const admissionRef = { current: source === 'loading' ? null : {
      detail: training, summary: source === 'summary' ? { levelLabel: 'D' } : null,
    } };
    let checks = 0;
    const g = gate(async () => { checks++; return { data: unrated }; });
    const complete = callback('components/group-schedule/GroupSchedulePage.tsx', 'completeRegistration', {
      admissionRef, subscriptionUsageShadowEnabled: false, selectedId: training.id, TRIAL_GROUP_CHECKOUT_ENABLED: false,
      registrationRequestIdRef: { current: 1 }, checkLevel: g.render().checkLevel,
      pendingGroupVisit: () => assert.fail('admission must stop before booking'),
    });
    const pending = complete(training, { exercise, profile: { ...unrated, phone: 'fixture' } }, {});
    if (source === 'replaced') admissionRef.current = null;
    await pending;
    assert.equal(checks, ['loading', 'replaced'].includes(source) ? 0 : 1, source);
  }
});

test('both game pages verify the level before a new join and keep payment recovery independent', () => {
  const games = read('components/games/GamesPage.tsx');
  const join = read('components/games/GameJoinPage.tsx');
  assert.equal(games.match(/if \(!await checkLevel\(activeGameRecord, profileId\)\) return;/g)?.length, 2);
  assert.match(join.slice(join.indexOf('const applyDecision =')), /await checkLevel\(actualGame, profile.id\)[\s\S]*const joiningProfile = levelProfileRef.current \?\? profile;[\s\S]*buildMyPlayer\(joiningProfile, actualGame\)/);
  assert.doesNotMatch(join.slice(join.indexOf('const confirmSplitJoinPayment ='), join.indexOf('const applyDecision =')), /levelProfileRef|checkLevel/);
  for (const page of [games, join]) assert.match(page, /\{levelOnboardingDialog\}/);
});

test('both game pages block out-of-quarter players, without changing training or recovery', async () => {
  for (const page of ['GamesPage', 'GameJoinPage']) {
    assert.match(read('components/games/' + page + '.tsx'), /useLevelOnboardingGate\(\w+, "game"\)/);
  }
  for (const payMode of ['self', 'split']) {
    const event = { settings: { payMode, minRating: 'D+', maxRating: 'D+' },
      metadata: { ratingRangePrecise: { minGrade: 'D+', minLevel: 2, maxGrade: 'D+', maxLevel: 3 } } };
    for (const ratingNumeric of [2.1, 2.24999, 2.25, 2.5, 2.74999, 2.75, 2.9]) {
      const expected = ratingNumeric >= 2.25 && ratingNumeric < 2.75;
      const fetch = async () => ({ data: { ...rated, level: { ...rated.level, rating: 'D+', ratingNumeric } } });
      const ui = gate(fetch, 'game');
      assert.equal(await ui.render().checkLevel(event, rated.id), expected);
      assert.equal(Boolean(ui.render().levelProfileRef.current), expected);
      if (!expected) {
        const dialog = ui.render().levelOnboardingDialog;
        assert.match(text(dialog), /D\+2–D\+3/);
        assert.match(text(dialog), /лист ожидания/);
        button(dialog, 'Вернуться к событию').onClick();
        assert.equal(ui.render().levelOnboardingDialog, null);
      }
      assert.equal(await gate(fetch).render().checkLevel(event, rated.id), true);
    }
  }
});

test('each precise boundary matches the player ledger, including plus grades and the ceiling', () => {
  const ledger = load('services/player-rating/ledger.ts');
  for (const band of ledger.PLAYER_RATING_BANDS) {
    for (const step of ledger.ratingSublevelsForBand(band)) {
      const game = { settings: { minRating: band.grade, maxRating: band.grade },
        metadata: { ratingRangePrecise: { minGrade: band.grade, minLevel: step.index,
          maxGrade: band.grade, maxLevel: step.index } } };
      for (const score of [step.min, step.max - 0.00001, step.max]) {
        const inside = ledger.ratingGradeFromNumeric(score) === band.grade && ledger.ratingSublevelFromNumeric(score).index === step.index;
        assert.equal(helpers.gameQuarterAdmission(game, score), inside ? 'allow' : 'outside');
      }
    }
  }
});

test('waitlist intent never turns into a payment after a refresh, reservation or expiry', async () => {
  for (const split of [true, false]) for (const change of ['seat opened', 'server opened', 'reserved', 'pending', 'disabled', 'read error', 'same']) {
    const commands = [];
    const game = { id: 'full', participants: [] };
    const decide = callback('components/games/GameJoinPage.tsx', 'applyDecision', {
      game, profile: { ...rated, phone: 'fixture' }, subscriptionUsageShadowEnabled: false,
      loadedSessionCurrent: { current: () => true },
      LEGACY_ROSTER_BRIDGE_ENABLED: true, normalizePhone: String,
      setSubmitting() {}, setDecisionError() {}, setGame() {},
      apiFetchPadelGameRecord: async () => change === 'read error' ? { error: {} } : { data: game },
      viewerQueue: () => change === 'server opened' ? { full: false } : undefined,
      isFullForJoin: () => change !== 'seat opened', resolveWaitlistEnabled: () => change !== 'disabled',
      resolveCanonicalReservationId: () => change === 'reserved' ? 'reserved' : null,
      findMySplitPayment: () => change === 'pending' ? { status: 'PAYMENT_PENDING' } : null,
      isSplitPaymentGame: () => split, resolveMyDecision: () => 'NONE', checkLevel: async () => true,
      dedupePlayers: x => x, resolveMaxPlayers: () => 4,
      apiCommandPadelGameRoster: async (_, action) => { commands.push(action); return { error: {} }; },
      apiCreatePadelSplitParticipantPayment: () => assert.fail('payment must not start'),
    });
    await decide('waitlist');
    assert.deepEqual(commands, change === 'same' ? ['JOIN_WAITLIST'] : []);
  }
});

test('profile shows actionable CUP status by the avatar only for conflict and unavailability', () => {
  const h = hooks();
  const { UserProfile } = load('components/cabinet/UserProfile.tsx', {
    react: h.react, '../../hooks/useDeadlineCountdown': { useDeadlineCountdown: () => 0 },
    '../../utils/referralSubscription': { formatReferralCountdownLabel: () => null },
    '../../utils/customFields': { CUSTOM_FIELD_IDS: {}, getCustomFieldValue: () => undefined, parseNumericLevel: () => null },
  });
  for (const [status, message] of [['CONFLICT', 'Требуется сверка уровня'], ['UNAVAILABLE', 'Уровень недоступен'], ['UNRATED', null]]) {
    const profile = { ...unrated, deposit: 0, level: { ...unrated.level, status } };
    const tree = h.render(() => UserProfile({ profile }));
    const hint = nodes(tree).find(n => n.props?.className === 'cab-avatar-level-status');
    if (!message) assert.equal(hint, undefined);
    else {
      assert.equal(hint.props.role, 'status');
      assert.equal(text(hint), message);
    }
  }
});

test('card display follows client IDs and session, never overwrites a roster or reuses late data', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = hooks(), requests = [];
  let session = 'one';
  const player = Object.freeze({ id: 'a', rating: 'A', ratingNumeric: 6, phone: 'shared' });
  const other = { ...player, id: 'b' };
  const { useGameRosterLevels } = load('components/games/useGameRosterLevels.ts', {
    react: h.react, '../../consts/api_config': { CLUB_ON_SITE_BOOKING: false },
    '../../utils/authTokenStorage': { readAuthToken: () => session },
    '../../utils/apiClient': { canonicalPlayerLevels(ids, token, mode) {
      const job = deferred();
      requests.push({ ...job, ids, token, mode });
      return job.promise;
    } },
  });
  const render = (id, players = [player]) => h.render(() => useGameRosterLevels(id, players));
  const tick = () => t.mock.timers.tick(200);
  assert.equal(render('first')(player).rating, null);
  render(null);
  tick();
  assert.equal(requests.length, 0);
  render('first', [player, other, player]);
  tick();
  render('first', [other, { ...player, status: 'CONFIRMED' }]);
  tick();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].ids, ['a', 'b']);
  assert.equal(requests[0].mode, 'refresh');
  render('second');
  tick();
  requests[0].resolve(new Map([['a', { rating: 'C' }]]));
  await requests[0].promise;
  assert.equal(render('second')(player).rating, null);
  requests[1].resolve(new Map([['a', { rating: 'B', ratingNumeric: 4.1 }]]));
  await requests[1].promise;
  const display = render('second');
  assert.equal(display(player).rating, 'B');
  assert.equal(display(other).rating, null);
  assert.equal(player.rating, 'A');
  session = 'two';
  assert.equal(display(player).rating, null);
  assert.equal(render('second')(player).rating, null);
  tick();
  assert.equal(requests[2].token, 'two');
  render('second', [other]);
  tick();
  requests[2].resolve(new Map([['a', { rating: 'B' }]]));
  requests[3].resolve(new Map());
  await requests[3].promise;
  assert.equal(render('second', [other])(other).rating, null);
});

const paidSchedule = {
  id: 'game', status: 'PAID', payment: { paid: true }, metadata: { schedulePaymentVersion: 1 },
  booking: { date: '2099-12-01', timeFrom: '10:00', timeTo: '11:00', studioId: 'studio', roomId: 'room' },
};
const pendingSchedule = { ...paidSchedule, status: 'PAYMENT_PENDING', payment: { paid: false } };

test('new split seats require confirmed schedule payment, keeping legacy games compatible', () => {
  for (const current of [null, pendingSchedule, { ...paidSchedule, payment: null }, { ...paidSchedule, archived: true },
    { ...paidSchedule, id: 'other' }, { ...paidSchedule, metadata: {} }, { ...paidSchedule, status: 'CANCELLED' }]) {
    assert.ok(newSplitJoinError(paidSchedule, current));
  }
  assert.equal(newSplitJoinError(pendingSchedule, paidSchedule), null);
  const reserved = { ...paidSchedule, revision: 2 };
  assert.equal(newSplitJoinError(paidSchedule, reserved), JOIN_CHANGED);
  assert.equal(newSplitJoinError(paidSchedule, reserved, true), null);
  assert.ok(newSplitJoinError(paidSchedule, pendingSchedule, true));
  assert.equal(newSplitJoinError(paidSchedule, { ...reserved, settings: { payMode: "self" } }, true), JOIN_CHANGED);
  assert.equal(newSplitJoinError(paidSchedule, { ...paidSchedule, booking: { roomId: "other" } }), JOIN_CHANGED);
  const legacy = { ...pendingSchedule, metadata: {} };
  assert.equal(newSplitJoinError(legacy, legacy), null);
  assert.ok(newSplitJoinError(legacy, pendingSchedule));
});

for (const mode of ['subscription', 'one_time']) {
  test('card rechecks payment before reserving a seat or charging ' + mode, async () => {
    const invoice = { ...pendingSchedule, metadata: { ...pendingSchedule.metadata, splitPayment: { payments: [{ clientId: 'viewer' }] } } };
    for (const current of [pendingSchedule, null, paidSchedule, invoice]) {
      const calls = [], errors = [];
      const busy = { current: false };
      let reads = 0;
      const join = callback('components/games/GamesPage.tsx', 'handleSplitJoinCurrentUserFromDetails', {
        JOIN_CHANGED, canonicalViewerId: () => null, normalizePhoneForGame: String, newSplitJoinError, subscriptionUsageShadowEnabled: false, canCurrentUserJoinSplitGameInDetails: true,
        gameRecordId: 'game', activeGameRecord: paidSchedule, joiningSplitPayment: false, openingJoin: false,
        canStartDetailsJoin: () => true, detailsJoinPricePreview: { bySubscriptionId: { pass: { state: 'available' } } },
        profileId: 'viewer', profilePhoneNorm: 'fixture', normalizeComparableId: String, detailsSplitPaymentMetadata: {},
        splitPendingNowTs: 0, isSplitPaymentPendingExpired: () => false, checkLevel: async () => true, levelProfileRef: {},
        resolveGameVivaExerciseId: () => 'exercise', detailsSplitShareAmount: 100, detailsSplitShareCount: 4,
        generatePaymentRef: () => 'attempt', toFiniteNumber: () => null, detailsJoinSubmitInFlightRef: busy,
        setJoiningSplitPayment() {}, setGameRosterError: e => errors.push(e), setDetailsSplitJoinPending() {},
        resolveCurrentClientProfile: async () => ({ clientPhone: 'fixture' }),
        apiFetchPadelGameRecord: async (id, opts) => {
          calls.push([id, opts]);
          return { data: reads++ === 0 ? current : pendingSchedule };
        },
        isRecordObject: x => !!x, LEGACY_ROSTER_BRIDGE_ENABLED: true, resolveCanonicalReservationIdForPlayer: () => null,
        findActiveSplitPaymentForLeave: (payments, actor) => payments.find(row => row.clientId === actor.id),
        upsertGameRecordInStores: record => calls.push(record),
        apiCommandPadelGameRoster: async (_, action) => {
          calls.push(action);
          return { data: { relation: 'SEAT_RESERVED', reservationId: 'seat' } };
        },
        apiCreatePadelSplitParticipantPayment: () => calls.push('charge'),
      });
      await join(mode, 'pass');
      const readGame = ['game', { retries: 0, cache: 'no-store' }];
      assert.deepEqual(calls, current === paidSchedule ? [readGame, 'JOIN_GAME', readGame] : current === invoice ? [readGame, invoice] : [readGame]);
      assert.equal(busy.current, false);
      if (current) assert.match(errors.at(-1), current === invoice ? /уже есть/ : /оплаты игры организатором/);
    }
  });
}

test('invite keeps a pending personal invoice reachable without a new reservation', async () => {
  for (const invoice of [null, { status: 'PAYMENT_PENDING', paymentUrl: 'https://example.invalid/invoice' }]) {
    const errors = [], writes = [], location = {};
    const decide = callback('components/games/GameJoinPage.tsx', 'applyDecision', {
      JOIN_CHANGED, newSplitJoinError, game: paidSchedule, profile: { ...rated, phone: 'fixture' }, subscriptionUsageShadowEnabled: false,
      window: { location }, loadedSessionCurrent: { current: () => true }, normalizePhone: String,
      canStartSplitJoin: () => true, setSubmitting() {}, setDecisionError: e => errors.push(e),
      apiFetchPadelGameRecord: async () => ({ data: pendingSchedule }), findMySplitPayment: () => invoice,
      isSplitPaymentGame: () => true, isSplitPaymentInactiveStatus: () => false, LEGACY_ROSTER_BRIDGE_ENABLED: false,
      resolveMyDecision: () => 'NONE', apiCreatePadelSplitParticipantPayment: () => writes.push('charge'),
      apiCommandPadelGameRoster: () => writes.push('reserve'),
    });
    await decide('join', 'one_time');
    assert.deepEqual(writes, []);
    if (invoice) assert.equal(location.href, invoice.paymentUrl);
    else assert.match(errors.at(-1), /оплаты игры организатором/);
  }
});
