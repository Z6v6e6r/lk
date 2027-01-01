import './privateGameAccess.cases.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { residencyCreateVerificationMessage } from '../../src/components/games/subscriptionPricePreview.ts';
import { bookingEndIso, moscowBookingEndIso } from '../../src/utils/bookingEndTime.ts';
import { isRequestTimeoutError, runWithAbortTimeout } from '../../src/utils/requestTimeout.ts';
import { splitCreateDraftMode } from '../../src/utils/subscriptionDecisionContract.ts';
import { isSplitCreatePreDispatchRefusal, isSplitCreateVivaTokenRefreshRefusal } from '../../src/utils/splitCreateRecovery.ts';

const source = fs.readFileSync('src/components/games/GamesPage.tsx', 'utf8');
const file = ts.createSourceFile('GamesPage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations = new Map();
let button;
function visit(node) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) declarations.set(node.name.text, node);
  if (ts.isJsxOpeningElement(node) && node.tagName.getText(file) === 'button'
    && node.attributes.getText(file).includes('game-submit-inline')) button = node;
  ts.forEachChild(node, visit);
}
visit(file);
const emit = code => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

// Execute the production callbacks, not a copy of their control flow. No network.
function harness(stage) {
  const read = deferred();
  const state = { error: null, profileReads: 0, slotReads: 0, writes: 0, profileUpdates: 0, slotUpdates: 0, signal: null,
    cardPayloads: [], completed: [], step: null };
  const context = {
    opening: false, quoteReady: true,
    AbortController, Promise, Date, Math, Set, isRequestTimeoutError, runWithAbortTimeout,
    CLUB_ON_SITE_BOOKING: false, clubBookingOnly: false,
    scheduleView: false, subscriptionUsageShadowEnabled: false, studioId: 'studio', selectedDate: new Date('2030-01-01'),
    courtId: 'court', time: '20:00', duration: 60, selectedSlotId: 'slot', studioMasterServiceId: 'master',
    studioName: 'Station', selectedCourtName: 'Court', resolvedSelectedSubServiceIds: ['service'],
    activeModePreferredSubServiceId: 'service', activeModeSubServiceIds: ['service'], activeModePreferredRoomIds: [],
    resolvedGameFormat: 'doubles', GAME_BOOKING_MIN_LEAD_MINUTES: 30,
    checkGameBookingLeadTime: () => ({ ok: true }), hasRevalidatedGameSlot: () => true,
    matchesCourtNameByGameFormat: () => true, setTimeslots: () => state.slotUpdates++,
    profileId: stage === 'profile' ? null : 'client', profilePhone: stage === 'profile' ? null : 'synthetic-phone',
    setProfileId: value => { state.profileUpdates++; context.profileId = value; },
    setProfilePhone: value => { state.profileUpdates++; context.profilePhone = value; },
    apiFetchProfile: signal => { state.profileReads++; state.signal = signal; return read.promise; },
    apiFetchMasterServiceTimeslots: (_date, { signal }) => { state.slotReads++; state.signal = signal; return read.promise; },
    validateGamePublicationFields: () => true, splitPaymentAvailable: true,
    setLoadingPay: value => { context.loadingPay = value; }, setPayError: value => { state.error = value; },
    setGameRecordError: () => {}, setGamePreparationStage: value => { context.gamePreparationStage = value; },
    gamePreparationRef: { current: null }, splitSubscriptionSubmitInFlightRef: { current: false },
    gameCreationRef: { current: null }, gameCreationPending: false,
    setGameCreationPending: value => { context.gameCreationPending = value; },
    privateGameNotice: "В приватной игре подписка недоступна", splitSubscriptions: [], publicSplitPricePreview: { bySubscriptionId: {} },
    hasPendingPadelSplitCreate: () => false,
    readAuthToken: () => 'synthetic-session',
    profileSessionCurrent: () => context.readAuthToken() === 'synthetic-session',
    publicCreateDefaultRatingRangeAppliedRef: { current: false },
    formatDateLocalIso: () => '2030-01-01', addMinutesToTime: () => '21:00', generatePaymentRef: () => 'ref',
    buildBaseRedirectUrl: () => 'synthetic-url', PAYMENT_REF_QUERY_KEY: 'ref', activeSplitPaymentPromoConfig: { enabled: false },
    paymentAmount: 8000, splitShareCount: 4, DEFAULT_PADEL_SPLIT_PAYMENT_PROMO_CONFIG: { baseShareAmount: 2000 },
    resolveSplitBaseShareAmount: () => 2000, splitHasEligibleSubscriptions: true,
    SPLIT_OPEN_GAME_DIRECTION_ID: 4588, SPLIT_OPEN_GAME_EXERCISE_TYPE_ID: 1613,
    apiCreatePadelSplitGamePayment: async () => { state.writes++; return { error: { message: 'test stop' } }; },
    apiPayMasterService: async () => { state.writes++; return { error: { message: 'test stop' } }; },
    resolveSubscriptionCategoryDailyLimitErrorMessage: () => null,
    splitCreateDraftMode, isSplitCreatePreDispatchRefusal, isSplitCreateVivaTokenRefreshRefusal, residencyCreateVerificationMessage,
    isRecordObject: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    resolveSubscriptionDecisionPresentation: () => ({}), formatSubscriptionDecisionPresentation: () => 'test stop',
    canProceedToPayment: true, loadingPay: false, gamePreparationStage: null,
    subscriptionUsageShadow: { busy: false }, publicCreateNeedsSplitSubscriptionSelection: false, hiddenOneTimeSelection: false, matrixQuoteMissing: false,
    hadAutomaticResidency: false,
    splitPaymentSelected: true, splitCheckoutMode: 'subscription', splitHasSubscriptionPaymentOptions: true,
    publicCreateSurchargeMinor: null, selectedSplitSubscriptionId: 'subscription', formatPrice: String,
    participants: [], waitlistPlayers: [], profileName: 'Synthetic player', profileGrade: null, profileRatingNumeric: null,
    profilePhoto: null, SPLIT_PAYMENT_DEADLINE_MINUTES: 25, normalizePhoneForGame: value => value,
    buildGameAllRelatedPhones: () => [], bookingEndIso, moscowBookingEndIso, GAME_BOOKING_UTC_OFFSET: '+03:00',
    effectiveRatingGame: false, isPrivate: false, gameTitleDraft: 'Synthetic game', gameParticipantCommentDraft: 'Synthetic comment',
    gameJoinPriceDraft: '', publicCreatePreciseRatingMetadata: {}, buildCommunityAutopublishMetadata: () => ({}),
    buildCommunityAutopublishMetadataFields: () => ({}), buildGameOptionalMetadataFields: value => value,
    completePadelSplitCreate: id => state.completed.push(id),
    apiCreatePadelGameRecord: async payload => { state.cardPayloads.push(payload); return { data: { id: 'pay_original', status: 'PAID' } }; },
    buildInviteFallbackUrl: () => '/synthetic-invite', resolveGameInviteUrl: () => '/synthetic-invite',
    upsertGameRecordInStores: () => {}, runPaidGameCommunityMembershipAndPublication: async () => {},
    setGameRecordId: () => {}, setGameRecordStatus: () => {}, setInviteLink: () => {}, setGamePaymentUrl: () => {},
    setGamePaid: () => {}, setGameSnapshot: () => {}, setConfirmCancelUnpaidGame: () => {},
    mergeMatchSnapshots: () => ({}), buildMatchSnapshotFromPayload: () => ({}), buildMatchSnapshotFromRecord: () => ({}),
    pushCabinetFlashNotice: () => {}, setStep: value => { state.step = value; },
  };
  vm.createContext(context);
  for (const name of ['resolveCurrentClientProfile', 'revalidateSelectedSlotForPayment', 'prepareGamePayment',
    'handleSplitGamePay', 'submitSplitGamePayment', 'handleMasterServicePay', 'handleCreateSubmit']) {
    const callback = declarations.get(name).initializer.arguments[0].getText(file);
    vm.runInContext(emit(`globalThis.${name} = ${callback}`), context);
  }
  function visual() {
    for (const name of ['publicCreateSubscriptionSubmitTitle', 'publicCreateFinalSubmitTitle']) {
      vm.runInContext(emit(`globalThis.${name} = ${declarations.get(name).initializer.getText(file)}`), context);
    }
    const attribute = name => button.attributes.properties.find(node => node.name?.getText(file) === name).initializer.expression.getText(file);
    return { label: context.publicCreateFinalSubmitTitle, disabled: vm.runInContext(attribute('disabled'), context),
      busy: vm.runInContext(attribute('aria-busy'), context) };
  }
  return { read, state, context, visual, submit: () => context.submitSplitGamePayment('subscription', 'subscription') };
}

test('losing an automatically selected renewal blocks CREATE instead of charging the full share', () => {
  const h = harness('slot');
  Object.assign(h.context, {
    hadAutomaticResidency: true, matrixCheckout: false, usePublicCreateWizard: true,
    splitSubscriptionsLoading: false, splitHasSubscriptionPaymentOptions: false,
    selectedSplitSubscriptionId: null, matrixSelectedId: null, splitSubscriptionPaymentOptions: [],
    submitSplitGamePayment: () => assert.fail('unexpected payment'),
  });
  const missing = declarations.get('matrixQuoteMissing').initializer.getText(file);
  h.context.matrixQuoteMissing = vm.runInContext(emit(missing), h.context);
  assert.equal(h.visual().disabled, true);
  assert.equal(h.visual().label, 'Выберите доступный способ оплаты');
  h.context.handleCreateSubmit();
  assert.match(h.state.error, /Обновите стоимость/);
  assert.equal(h.state.writes, 0);
});

for (const stage of ['profile', 'slot']) {
  test(`pending ${stage}: visible busy state, deadline unlocks, late read cannot create or overwrite state`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const h = harness(stage);
    const first = h.submit();
    await flush();
    assert.match(h.visual().label, stage === 'profile' ? /Проверяем профиль/ : /Проверяем доступность корта/);
    assert.equal(h.visual().disabled, true);
    assert.equal(h.visual().busy, true);
    await h.submit();
    assert.equal(h.state.profileReads + h.state.slotReads, 1);
    t.mock.timers.tick(20_000);
    await first;
    assert.match(h.state.error, /Проверка данных заняла слишком много времени/);
    assert.doesNotMatch(h.state.error, /Игра не создана/);
    assert.equal(h.visual().disabled, false);
    assert.equal(h.visual().busy, false);
    assert.equal(h.state.signal.aborted, true);
    assert.equal(h.state.writes, 0);
    assert.equal(h.context.splitSubscriptionSubmitInFlightRef.current, false);
    h.read.resolve(stage === 'profile' ? { data: { id: 'late-client', phone: 'synthetic-phone' } } : { data: [] });
    await flush();
    assert.equal(h.state.writes, 0);
    assert.equal(h.state.profileUpdates, 0);
    assert.equal(h.state.slotUpdates, 0);
    assert.match(h.state.error, /Проверка данных заняла слишком много времени/);
  });
}

test('a fresh submission succeeds while the timed-out read later resolves', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness('slot');
  const first = h.submit();
  await flush();
  t.mock.timers.tick(20_000);
  await first;
  h.context.apiFetchMasterServiceTimeslots = async () => ({ data: [] });
  await h.submit();
  assert.equal(h.state.writes, 1);
  h.read.resolve({ data: [] });
  await flush();
  assert.equal(h.state.writes, 1);
});

test('closing or changing the selection cancels preparation without a late write', async () => {
  const h = harness('slot');
  const pending = h.submit();
  await flush();
  h.context.gamePreparationRef.current.abort(); // production effect cleanup
  await pending;
  assert.equal(h.state.signal.aborted, true);
  assert.equal(h.visual().busy, false);
  h.read.resolve({ data: [] });
  await flush();
  assert.equal(h.state.writes, 0);
  assert.equal(h.state.slotUpdates, 0);
});

test('full-court payment also stops before a write on preparation timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness('profile');
  const pending = h.context.handleMasterServicePay();
  await flush();
  t.mock.timers.tick(20_000);
  await pending;
  h.read.resolve({ data: { id: 'late-client', phone: 'synthetic-phone' } });
  await flush();
  assert.equal(h.state.writes, 0);
  assert.equal(h.visual().busy, false);
});

test('a normal submission reaches CREATE once after successful revalidation', async () => {
  const h = harness('slot');
  const pending = h.submit();
  await flush();
  h.read.resolve({ data: [] });
  await pending;
  assert.equal(h.state.writes, 1);
  assert.equal(h.visual().busy, false);
});

test('pending CREATE stays busy; unresolved recovery shows a neutral check action without another CREATE', async () => {
  const h = harness('slot');
  const create = deferred();
  h.context.apiCreatePadelSplitGamePayment = () => { h.state.writes++; return create.promise; };
  const pending = h.submit();
  await flush();
  h.read.resolve({ data: [] });
  await flush();
  assert.equal(h.state.writes, 1);
  assert.equal(h.visual().label, 'Создаём игру…');
  assert.equal(h.visual().busy, true);
  assert.equal(h.visual().disabled, true);
  await h.submit();
  assert.equal(h.state.writes, 1);
  create.resolve({ data: null, status: 202, error: { status: 202, raw: { state: 'PENDING_CONFIRMATION' } } });
  await pending;
  assert.equal(h.visual().busy, false);
  assert.equal(h.state.writes, 1);
  assert.equal(h.state.error, null);
  assert.equal(h.context.gameCreationPending, true);
  assert.equal(h.visual().label, 'Проверить создание игры');
});

test('token refresh restores the create button and displays a manual retry without persisting a card', async () => {
  const h = harness('slot');
  h.context.apiCreatePadelSplitGamePayment = async () => {
    h.state.writes++;
    return { data: null, status: 503, error: { status: 503, raw: {
      error: 'Авторизация Viva временно обновляется',
      details: { code: 'VIVA_SERVICE_TOKEN_REFRESH_IN_PROGRESS', retryAfterSeconds: 1 },
    } } };
  };
  const submit = h.submit();
  await flush(); h.read.resolve({ data: [] }); await submit;
  assert.match(h.state.error, /повторите попытку/);
  assert.equal(h.context.gameCreationPending, false);
  assert.equal(h.visual().label, 'Создать игру по подписке');
  assert.equal(h.visual().busy, false);
  assert.equal(h.visual().disabled, false);
  assert.equal(h.state.cardPayloads.length, 0);
  assert.equal(h.state.writes, 1);
});

test('CREATE shows the exact verification or term refusal from the pre-dispatch response', async () => {
  for (const [reasonCode, message] of [
    ['RESIDENCY_BOOKING_CONTEXT_TEMPORARY', 'Не удалось проверить скидку. Обновите стоимость.'],
    ['SUBSCRIPTION_DATE_NOT_COVERED', 'Срок абонемента не покрывает время игры'],
  ]) {
    const h = harness('slot');
    h.context.apiCreatePadelSplitGamePayment = async () => {
      h.state.writes++;
      return { data: null, status: 409, error: { status: 409, raw: { details: {
        code: 'RESIDENCY_CREATE_REJECTED_BEFORE_DISPATCH', operationId: 'fixture-operation', reasonCode,
      } } } };
    };
    const submit = h.submit();
    await flush();
    h.read.resolve({ data: [] });
    await submit;
    assert.equal(h.state.error, message);
    assert.equal(h.state.writes, 1);
    assert.equal(h.context.gameCreationPending, false);
    assert.deepEqual(h.state.cardPayloads, []);
  }
});

test('the check button keeps the original subscription even if the organiser selected whole-court payment', async () => {
  const h = harness('slot');
  h.context.gameCreationPending = true;
  h.context.splitPaymentSelected = false;
  h.context.hasPendingPadelSplitCreate = () => true;
  h.context.apiPayMasterService = async () => assert.fail('the check button must not create another booking');
  let checks = 0;
  h.context.apiCreatePadelSplitGamePayment = async (params, options) => {
    assert.equal(params.paymentMode, 'subscription');
    assert.equal(options.recoveryOnly, true);
    checks++;
    return { data: null, status: 409, error: { status: 409, message: 'Нажмите кнопку создания игры ещё раз.', raw: {
      code: 'SPLIT_CREATE_RESULT_RETRY_REQUIRED',
    } } };
  };
  assert.equal(h.visual().label, 'Проверить создание игры');
  h.context.handleCreateSubmit();
  await flush();
  assert.equal(checks, 1);
  assert.equal(h.context.gameCreationPending, false);
  assert.match(h.state.error, /создания игры ещё раз/);
  assert.equal(h.state.cardPayloads.length, 0);
});

test('late confirmed result completes one LK card with original paymentRef and draft metadata', async () => {
  const h = harness('slot');
  h.context.apiCreatePadelSplitGamePayment = async (_params, options) => {
    h.state.writes++; options.onRecovery();
    assert.equal(h.context.gamePreparationStage, 'confirmation');
    return { data: { paymentRef: 'original-ref', operationId: 'original-operation', exerciseId: 'exercise', bookingId: 'booking',
      toPay: 0, shareAmount: 750, shareAmountMinor: 75000 } };
  };
  const pending = h.submit(); await flush(); h.read.resolve({ data: [] }); await pending;
  assert.equal(h.state.writes, 1);
  assert.equal(h.state.cardPayloads.length, 1);
  assert.equal(h.state.cardPayloads[0].paymentRef, 'original-ref');
  assert.equal(h.state.cardPayloads[0].metadata.gameTitle, 'Synthetic game');
  assert.equal(h.state.cardPayloads[0].metadata.participantComment, 'Synthetic comment');
  assert.equal(h.state.cardPayloads[0].metadata.splitPayment.shareAmount, 750);
  assert.deepEqual(h.state.completed, ['original-operation']);
  assert.equal(h.state.step, 'details');
  assert.equal(h.state.error, null);
});

test('auth change during LK card persistence prevents publication, completion and navigation', async () => {
  const h = harness('slot'); const card = deferred();
  let upserts = 0;
  h.context.apiCreatePadelSplitGamePayment = async () => ({ data: {
    paymentRef: 'original-ref', operationId: 'original-operation', exerciseId: 'exercise', bookingId: 'booking', toPay: 0 } });
  h.context.apiCreatePadelGameRecord = () => card.promise;
  h.context.upsertGameRecordInStores = () => upserts++;
  const pending = h.submit(); await flush(); h.read.resolve({ data: [] }); await flush();
  h.context.readAuthToken = () => 'new-session';
  card.resolve({ data: { id: 'pay_original' } }); await pending;
  assert.equal(upserts, 0); assert.equal(h.state.completed.length, 0); assert.equal(h.state.step, null);
});

test('unmount or changed selection discards a late confirmation before LK publication', async () => {
  const h = harness('slot'); const create = deferred();
  h.context.apiCreatePadelSplitGamePayment = () => create.promise;
  const pending = h.submit(); await flush(); h.read.resolve({ data: [] }); await flush();
  h.context.gameCreationRef.current.abort(); h.context.gameCreationRef.current = null;
  create.resolve({ data: { paymentRef: 'original-ref', exerciseId: 'exercise', bookingId: 'booking', toPay: 0 } });
  await pending;
  assert.equal(h.state.cardPayloads.length, 0);
  assert.equal(h.state.completed.length, 0);
});

test('checking an existing pending attempt skips fresh-slot admission and remains in recovery', async () => {
  const h = harness('slot');
  h.context.hasPendingPadelSplitCreate = () => true;
  h.context.apiCreatePadelSplitGamePayment = async () => ({ data: null, status: 202,
    error: { status: 202, raw: { state: 'PENDING_CONFIRMATION' } } });
  await h.submit();
  assert.equal(h.state.slotReads, 0);
  assert.equal(h.state.cardPayloads.length, 0);
  assert.equal(h.context.gameCreationPending, true);
});

const apiSource = fs.readFileSync('src/utils/apiClient.ts', 'utf8');
const apiFile = ts.createSourceFile('apiClient.ts', apiSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
function apiFunction(name, context) {
  const declaration = apiFile.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  const text = declaration.getText(apiFile).replace(/^export /, '');
  vm.runInContext(emit(`${text};globalThis.extracted = ${name}`), context);
  return context.extracted;
}

test('cancelled bootstrap stops nested reads and never marks its cache complete', async () => {
  const owner = new AbortController();
  const firstRead = deferred();
  const calls = [];
  const completeCache = new Set();
  const context = vm.createContext({
    API_BASE: 'https://example.invalid', TENANT_KEY: 'synthetic',
    masterServiceBootstrapCache: completeCache,
    request: (_url, options) => { calls.push(options.signal); return firstRead.promise; },
  });
  const bootstrap = apiFunction('bootstrapMasterService', context);
  const pending = bootstrap('master', 'studio', owner.signal);
  assert.equal(calls[0], owner.signal);
  owner.abort();
  firstRead.resolve({ data: [] });
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls.length, 1);
  assert.equal(completeCache.size, 0);
});

test('cancelled master-service discovery does not start a fallback read', async () => {
  const owner = new AbortController();
  const firstRead = deferred();
  const calls = [];
  const cache = new Map();
  const context = vm.createContext({
    API_BASE: 'https://example.invalid', TENANT_KEY: 'synthetic', masterServiceByStudioCache: cache,
    request: (_url, options) => { calls.push(options.signal); return firstRead.promise; },
  });
  const discover = apiFunction('resolveMasterServiceIdByStudio', context);
  const pending = discover('studio', owner.signal);
  owner.abort();
  firstRead.resolve({ error: { status: null } });
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls[0], owner.signal);
  assert.equal(calls.length, 1);
  assert.equal(cache.size, 0);
});

test('timeslot lookup passes the same signal through discovery, bootstrap and the final read', async () => {
  const owner = new AbortController();
  const read = deferred();
  const signals = [];
  const context = vm.createContext({
    zavidovoPeriod: () => 'ordinary',
    API_BASE: 'https://example.invalid', TENANT_KEY: 'synthetic', ENABLE_MASTER_SERVICE_AUTO_DISCOVERY: true,
    resolveMasterServiceIdByStudio: async (_studio, signal) => { signals.push(signal); return 'master'; },
    bootstrapMasterService: async (_master, _studio, signal) => { signals.push(signal); },
    uniqueIds: ids => ids, isUuidLike: () => true,
    masterServiceStudioPreferredSubServiceCache: new Map(), masterServiceStudioPreferredRoomIdsCache: new Map(),
    request: (_url, options) => { signals.push(options.signal); return read.promise; },
  });
  const lookup = apiFunction('apiFetchMasterServiceTimeslots', context);
  const pending = lookup('2030-01-01', { studioId: 'studio', signal: owner.signal });
  await flush();
  assert.equal(signals.length, 3);
  assert.ok(signals.every(signal => signal === owner.signal));
  owner.abort();
  read.resolve({ data: [] });
  await assert.rejects(pending, { name: 'AbortError' });
});

test('a stale schedule server stops checkout before the slot or any write', async () => {
  const h = harness('slot');
  h.context.scheduleView = true;
  h.context.hasSchedulePaymentSupport = async () => false;
  await h.submit();
  assert.equal(h.state.slotReads, 0);
  assert.equal(h.state.writes, 0);
  assert.match(h.state.error, /Бронь не создана/);
});

test('server-owned card never posts a second card, including a stale or missing readback', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  for (const data of [{ id, status: 'PAID' }, null, { id, status: 'CANCELLED' },
    { id, status: 'PAID', booking: { roomId: 'other' } }, { id: 'foreign', status: 'PAID' }]) {
    const h = harness('slot');
    let reads = 0;
    h.context.apiCreatePadelSplitGamePayment = async params => {
      assert.equal(params.createCard.version, 1);
      assert.equal(params.createCard.gameTitle, 'Synthetic game');
      return { data: { serverCardId: id, operationId: 'original', paymentRef: 'ref', toPay: 0,
        bookingId: 'booking', exerciseId: 'exercise' } };
    };
    h.context.apiFetchPadelGameRecord = async key => {
      reads++;
      assert.equal(key, id);
      return { data };
    };
    const pending = h.submit(); await flush(); h.read.resolve({ data: [] }); await pending;
    assert.equal(reads, 1);
    assert.equal(h.state.cardPayloads.length, 0);
    const valid = data?.id === id && data.status === 'PAID' && !data.booking;
    assert.deepEqual(h.state.completed, valid ? ['original'] : []);
    assert.equal(h.state.step, valid ? 'details' : null);
    assert.equal(h.context.gameCreationPending, !valid);
  }
});

test('unverified surcharge keeps the same attempt, shows support and never saves a paid card', async () => {
  const h = harness('slot');
  h.context.apiCreatePadelSplitGamePayment = async (_params, options) => {
    if (!options.recoveryOnly) h.state.writes++;
    return { data: null, status: 202, error: { status: 202, raw: {
      state: 'PENDING_CONFIRMATION', code: 'SPLIT_CREATE_INVOICE_REVIEW',
    } } };
  };
  const submit = h.submit();
  await flush(); h.read.resolve({ data: [] }); await submit;
  assert.match(h.state.error, /Бронь сохранена.*поддержку.*Новую бронь создавать не нужно/);
  assert.equal(h.visual().label, 'Проверить создание игры');
  await h.submit();
  assert.equal(h.state.writes, 1);
  assert.equal(h.state.cardPayloads.length, 0);
  assert.equal(h.context.gameCreationPending, true);
});

const covered = { state: 'available', amountMinor: 0, paidMinutes: 0, confirmedSubscriptionId: 'subscription' };

test('schedule: each fully covered hour revalidates its slot and creates one subscription game without paid checkout', async () => {
  for (const [id, time, end] of [['first', '21:30', '22:30'], ['second', '22:30', '23:30']]) {
    const h = harness('slot');
    Object.assign(h.context, {
      scheduleView: true, isPrivate: false, time, addMinutesToTime: () => end,
      hasSchedulePaymentSupport: assert.fail, hasZavidovoPaymentSupport: assert.fail,
      publicSplitPricePreview: { bySubscriptionId: { [id]: { ...covered, confirmedSubscriptionId: id } } },
      apiCreatePadelSplitGamePayment: async params => {
        h.state.writes++;
        assert.equal(params.clientSubscriptionId, id);
        assert.equal(params.paymentMode, 'subscription');
        assert.equal(params.createPrivate, false);
        assert.equal(params.fromTime, time);
        assert.equal(params.toTime, end);
        return { data: { operationId: id, exerciseId: 'exercise', bookingId: 'booking', toPay: 0 } };
      },
    });
    const first = h.context.submitSplitGamePayment('subscription', id);
    await flush();
    await h.context.submitSplitGamePayment('subscription', id);
    assert.equal(h.state.slotReads, 1);
    assert.equal(h.state.writes, 0);
    h.read.resolve({ data: [] });
    await first;
    assert.equal(h.state.writes, 1);
    assert.equal(h.state.cardPayloads.length, 1);
    assert.equal(h.state.cardPayloads[0].metadata.schedulePaymentVersion, undefined);
    assert.deepEqual(h.state.completed, [id]);
    assert.equal(h.state.step, 'details');
  }
});

test('schedule: payment support is still required for surcharges, mismatches and ordinary checkout', async () => {
  for (const variant of [{ amountMinor: 100 }, { paidMinutes: 30 }, { state: 'checking' },
    { confirmedSubscriptionId: 'other' }, 'one_time', 'self']) {
    const h = harness('slot');
    h.context.scheduleView = true;
    h.context.publicSplitPricePreview.bySubscriptionId.subscription = { ...covered, ...variant };
    let checks = 0;
    h.context.hasSchedulePaymentSupport = async () => { checks++; return false; };
    if (variant === 'self') await h.context.handleMasterServicePay();
    else if (variant === 'one_time') await h.context.submitSplitGamePayment('one_time', 'subscription');
    else await h.submit();
    assert.equal(checks, 1);
    assert.equal(h.state.slotReads, 0);
    assert.equal(h.state.writes, 0);
    assert.match(h.state.error, /Бронь не создана/);
  }
});

test('a changed server price cannot save a free card or redirect without a verified paid checkout', async () => {
  const h = harness('slot');
  h.context.scheduleView = true;
  h.context.publicSplitPricePreview.bySubscriptionId.subscription = covered;
  let checks = 0;
  h.context.hasSchedulePaymentSupport = async () => { checks++; return false; };
  h.context.apiCreatePadelSplitGamePayment = async (_, options) => {
    if (!options.recoveryOnly) h.state.writes++;
    return { data: { operationId: 'original', toPay: 50, paymentUrl: 'https://example.invalid/pay' } };
  };
  const first = h.submit();
  await flush();
  h.read.resolve({ data: [] });
  await first;
  assert.equal(h.context.gameCreationPending, true);
  assert.match(h.state.error, /Не создавайте игру повторно/);
  assert.equal(checks, 0);
  h.context.gameCreationPending = false; // Reloaded widget still has the persisted attempt.
  h.context.hasPendingPadelSplitCreate = () => true;
  h.context.publicSplitPricePreview.bySubscriptionId.subscription = { ...covered, amountMinor: 5000 };
  await h.submit();
  assert.equal(checks, 1);
  assert.equal(h.state.writes, 1);
  assert.equal(h.state.slotReads, 1);
  assert.equal(h.context.gameCreationPending, true);
  assert.equal(h.state.cardPayloads.length, 0);
  assert.deepEqual(h.state.completed, []);
});

test('Zavidovo still checks its own capability and closes the payment window on refusal', async () => {
  const h = harness('slot');
  let checks = 0, closed = 0;
  Object.assign(h.context, {
    opening: true, scheduleView: true, openPendingPaymentWindow: () => ({}),
    closePendingPaymentWindow: () => { closed++; }, hasSchedulePaymentSupport: assert.fail,
    hasZavidovoPaymentSupport: async () => { checks++; return false; },
  });
  await h.context.handleMasterServicePay();
  assert.equal(checks, 1);
  assert.equal(closed, 1);
  assert.equal(h.state.writes, 0);
  assert.match(h.state.error, /Бронь не создана/);
});

test('checkout freezes the displayed level range and rejects a cached identity on account change', async () => {
  for (const phase of ['before', 'during']) {
    const h = harness('slot');
    if (phase === 'before') h.context.readAuthToken = () => 'other';
    const pending = h.submit();
    await flush();
    assert.equal(h.context.publicCreateDefaultRatingRangeAppliedRef.current, true);
    h.context.readAuthToken = () => 'other';
    h.read.resolve({ data: [] });
    await pending;
    assert.equal(h.state.writes, 0);
    assert.ok(h.state.error);
  }
});

test('private schedule rejects an ordinary subscription before booking but keeps residency', async () => {
  for (const resident of [false, true]) {
    const h = harness('slot');
    Object.assign(h.context, { scheduleView: true, isPrivate: true,
      splitSubscriptions: [{ subscriptionId: 'subscription', residencyGameCandidate: resident }],
      publicSplitPricePreview: { bySubscriptionId: { subscription: covered } },
    });
    h.read.resolve({ data: [] });
    await h.submit();
    assert.equal(h.state.writes, Number(resident));
    if (!resident) assert.match(h.state.error, /приватной/);
  }
});
