import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registrationReadFailed, registeredEvent, eventTariffs, rejectEventCheckout, fullEvent, fullEventPrice, guestEventPrice, gameBenefit, ordinaryTariff, ordinaryQuote } from '../../src/components/booking-matrix/nativeQuote.ts';
import { friendsTournamentDirection, twoHourOfferPrice } from '../../src/components/booking-matrix/subscriptionOffers.ts';
import { bookingButtonText, defaultPaymentOption, orderSummary } from '../../src/components/booking-matrix/bookingCheckout.ts';
import { purchasePickerOption, recommendedPurchaseChoice } from '../../src/components/booking-matrix/purchaseChoices.ts';
import { publicTrainingCost, trainingSchedulePrice } from '../../src/components/booking-matrix/trainingSchedulePrice.ts';
import { scheduleReadState } from '../../src/components/booking-matrix/scheduleState.ts';
import { scopeBookingSkin } from '../../src/components/booking-matrix/scopeBookingSkin.ts';
import type { TournamentRegistrationState, TournamentVivaCheckout, TournamentVivaProduct } from '../../src/utils/tournamentSignupApi.ts';

const tariff: TournamentVivaProduct = { id: 'tariff', source: 'one-time', type: 'SERVICE', name: 'Разовое участие',
  cost: 122550, visitsTotal: null, raw: {} };
const pass: TournamentVivaProduct = { ...tariff, id: 'instance', source: 'client-subscription',
  type: 'SUBSCRIPTION', name: 'Энергия 5', visitsTotal: 5,
  raw: { visitsLeft: 2, clientSubscriptionId: 'instance', productId: 'dfa72adf-233b-4285-8d69-e5eab4234fbe' } };

test('native quote preserves original objects, uses minor units once, and defaults to money before pass consent', () => {
  const match = ordinaryTariff([tariff], [pass])!;
  assert.equal(match.pass, pass);
  assert.equal(match.tariff, tariff);
  assert.equal(match.remaining, 2);
  for (const service of ['training', 'tournament'] as const) {
    const quote = ordinaryQuote(service, match.amountMinor, 90, match);
    assert.equal(defaultPaymentOption(quote.options)?.amount, 1225.5);
    assert.equal(bookingButtonText(quote.options[1]), 'Списать 1 тренировку и записаться');
    assert.equal(ordinaryQuote(service, match.amountMinor, 90, { remaining: 0 }).options.length, 1);
  }
  assert.equal(ordinaryQuote('game', 12345, 60).options[0].amount, 123.45);
});

test('rejects uncertain tariffs and cannot debit an unknown, empty or incompatible pack', () => {
  for (const cost of [null, 0, -1, 0.1, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(ordinaryTariff([{ ...tariff, cost }], []), null);
  }
  assert.equal(ordinaryTariff([tariff, tariff], []), null);
  assert.equal(ordinaryTariff([tariff], [pass, pass]), null);
  const valid = pass.raw as Record<string, unknown>;
  for (const raw of [{}, { visitsLeft: 2 }, { ...valid, clientSubscriptionId: 'other' },
    { ...valid, visitsLeft: 2.5 }, { ...valid, visitsLeft: 6 }, { ...valid, visitsLeft: -1 },
    { ...valid, product: { id: 'other' } }, { ...valid, productId: 'other' }]) {
    assert.equal(ordinaryTariff([tariff], [{ ...pass, raw }]), null);
  }
  assert.equal(ordinaryTariff([tariff], [{ ...pass, lk1MoneyDiscountCandidate: true }]), null);
  assert.equal(ordinaryTariff([tariff], [{ ...pass, name: 'Энергия 25', raw: { ...valid, productId: '9fb759fd-f70c-4395-84e7-57716df97e14' } }]), null);
  assert.throws(() => ordinaryQuote('game', 1, 90, { remaining: 1 }));
  assert.throws(() => ordinaryQuote('tournament', 1, NaN));
});

test('a catalogue price never creates an event quote, free booking or order', () => {
  const option = { kind: 'subscription', mode: 'offer', amount: null } as const;
  const item = { id: 'ra', name: 'РА', days: 30, price: 25000, option };
  assert.equal(orderSummary(option, null, item.price), null);
  assert.equal(recommendedPurchaseChoice([item]), undefined);
  assert.equal(purchasePickerOption([item])?.amount, null);
  assert.equal(defaultPaymentOption([option]), undefined);
  assert.equal(orderSummary({ ...option, amount: 0 }, null, null), null);
  assert.equal(orderSummary({ ...option, amount: 150.25 }, null, 123.45)?.total, 273.7);
});

test('Friends tournament selection uses exact exercise identity and consistent provider category IDs', () => {
  const match = (fields: Record<string, unknown>) => friendsTournamentDirection({
    verifiedExerciseId: 'event', exercise: { id: 'event', ...fields },
  }, 'event');
  const exercise = { id: 'event', directionId: 5278, typeId: 839 };
  assert.equal(friendsTournamentDirection({ exercise }, 'event'), undefined);
  assert.equal(friendsTournamentDirection({ exercise, verifiedExerciseId: 'other' }, 'event'), undefined);
  assert.equal(match({ directionId: 5278, typeId: 839 }), 5278);
  assert.equal(match({ direction: { id: '5280' }, exerciseType: { id: '1013' } }), 5280);
  for (const fields of [{ name: 'Время на друзей', friendsTournament: true }, { directionId: 5278 },
    { directionId: 5278, typeId: 1013 }, { directionId: 5280, typeId: 839 },
    { directionId: 5278, typeId: 839, direction: { id: 5280 } },
    { directionId: 5278, typeId: 839, exerciseTypeId: 1013 },
    { directionId: 5278, typeId: 839, type: { exerciseTypeId: 1013 } },
    { directionId: '5278.0', typeId: 839 }, { directionId: 5278, typeId: 839, id: 'foreign' }]) {
    assert.equal(match(fields), undefined);
  }
  assert.equal(friendsTournamentDirection(undefined, 'event'), undefined);
});

test('the special Friends format also needs explicit product coverage and a matching price', () => {
  const product = { id: '6b98e7e3-5bd3-4e94-9dc3-7723ea52513e', validityDays: 30, visits: 30, cost: 1980000,
    hasTypeLimitation: true, availableTypes: [1613, 839], hasDirectionLimitation: true, availableDirections: [4588, 5278] };
  assert.equal(twoHourOfferPrice(product, 5278), product.cost);
  assert.equal(twoHourOfferPrice(product, 5280), null);
  const extended = { ...product, availableDirections: [4588, 5278, 5280], availableTypes: [1613, 839, { id: 1013 }] };
  assert.equal(twoHourOfferPrice(extended, 5280), product.cost);
  for (const patch of [{ id: 'another' }, { discountPrice: 100 }, { validityDays: 7 }, { visits: 7 }, { currency: 'USD' },
    { availableTypes: [1613, 839] }, { availableDirections: [4588, 5278] }, { hasTypeLimitation: undefined }]) {
    assert.equal(twoHourOfferPrice({ ...extended, ...patch }, 5280), null);
  }
});

test('runtime contains no simulator, user-controlled eligibility, implicit checkout or mock success', () => {
  const root = new URL('../../src/components/booking-matrix/', import.meta.url);
  for (const file of readdirSync(root).filter(name => /\.tsx?$/.test(name))) {
    assert.doesNotMatch(readFileSync(new URL(file, root), 'utf8'),
      /location\.search|URLSearchParams|setRegistered|setPurchased|setPassRemaining|createPreviewOrder|apiCreate|startCheckout\(\s*['"]|PREVIEW_|\/dev\/booking-preview/);
  }
});

test('only an unambiguous original game quote can be used, with its own participant price and minutes', () => {
  const options = [{ subscriptionId: 'original' }];
  const original = {
    state: 'available' as const, confirmedSubscriptionId: 'original', basePriceMinor: 150000, amountMinor: 35000,
    paidMinutes: 30, discounted: true, detail: null, label: '', appliedSubscriptionProductId: 'b2e6a9d4-53b5-4f79-87ec-3fb076381e9b',
  };
  const benefit = gameBenefit(options, { original }, 150000, 90);
  assert.equal(benefit?.option.amount, 350);
  assert.equal(benefit?.option.freeMinutes, 60);
  assert.equal(benefit?.option.benefit, 'partial-hour');
  assert.equal(benefit?.id, 'original');
  assert.equal(gameBenefit([...options, ...options], { original }, 150000, 90), null);
  const resident = { ...original, paidMinutes: 90, amountMinor: 105000, appliedSubscriptionProductId: '4037a3a3-e551-4f9a-a9db-1410e46b8635' };
  assert.equal(gameBenefit(options, { original: resident }, 150000, 90)?.option.kind, 'residency');
  for (const change of [{ basePriceMinor: 200000 }, { amountMinor: null }, { paidMinutes: 91 },
    { appliedSubscriptionProductId: 'unknown' }, { confirmedSubscriptionId: 'another' }, { state: 'checking' as const },
    { amountMinor: 0 }, { ...resident, amountMinor: 0 }]) {
    assert.equal(gameBenefit(options, { original: { ...original, ...change } }, 150000, 90), null);
  }
});

test('ordinary price responses may omit SKU, but only verified metadata of the exact instance can supply it', () => {
  const options = [{ subscriptionId: 'original', verifiedProductId: 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759' }];
  const original = { state: 'available' as const, label: '', detail: null, confirmedSubscriptionId: 'original',
    amountMinor: 0, basePriceMinor: 100000, paidMinutes: 0, discounted: true };
  assert.equal(gameBenefit(options, { original }, 100000, 60)?.option.subscriptionPlan, 'ra');
  assert.equal(gameBenefit([{ subscriptionId: 'original' }], { original }, 100000, 60), null);
  const resident = '4037a3a3-e551-4f9a-a9db-1410e46b8635';
  const discount = { ...original, amountMinor: 70000, paidMinutes: 60 };
  assert.equal(gameBenefit([{ ...options[0], verifiedProductId: resident }], { original: discount }, 100000, 60), null);
  assert.equal(gameBenefit(options, { original: { ...discount, appliedSubscriptionProductId: resident } }, 100000, 60), null);
});

test('game benefits never exceed the verified plan or label a different surcharge as 30% off', () => {
  const ra = 'b91e14d1-fe6e-4d0b-be39-3e45ad86b759';
  const friendshipTwo = '6b98e7e3-5bd3-4e94-9dc3-7723ea52513e';
  const original = { state: 'available' as const, label: '', detail: null, confirmedSubscriptionId: 'original',
    amountMinor: 35001, basePriceMinor: 150003, paidMinutes: 30, discounted: true };
  const resolve = (sku: string, paidMinutes: number, amountMinor: number, duration = 90) =>
    gameBenefit([{ subscriptionId: 'original', verifiedProductId: sku }], {
      original: { ...original, paidMinutes, amountMinor },
    }, original.basePriceMinor, duration);
  const partial = resolve(ra, 30, 35001);
  assert.equal(partial?.option.overtimeDiscount, 30);
  assert.equal(partial?.option.amount, 350.01);
  assert.equal(partial?.option.freeMinutes, 60);
  assert.equal(resolve(ra, 30, 35000), null);
  assert.equal(resolve(ra, 30, 50001), null);
  assert.equal(resolve(ra, 90, 105003)?.option.benefit, 'discount');
  assert.equal(resolve(ra, 90, 105002), null);
  assert.equal(resolve(ra, 0, 0), null);
  assert.equal(resolve(friendshipTwo, 0, 0)?.option.benefit, 'free-hour');
  assert.equal(resolve(friendshipTwo, 0, 0, 150), null);
  assert.equal(resolve(ra, 0, 0, 45), null);
});

test('preview fonts and backgrounds apply to the route itself after Vite minification', () => {
  const skin = readFileSync(new URL('../../src/lk-pilot/lk2-skin.css', import.meta.url), 'utf8');
  for (const css of [skin, skin.replaceAll("'lk2'", 'lk2').replaceAll(', ', ',')]) {
    const scoped = scopeBookingSkin(css);
    assert.ok(scoped.includes('[data-matrix-route]:is(.game-container, .group-schedule-page, .matrix-comparison)'));
    assert.ok(scoped.includes('[data-matrix-route="TOURNAMENT"] { font-family: var(--ui-font); }'));
    assert.ok(scoped.includes(':is(#root [data-matrix-route], #lk-overlay [data-matrix-route], [data-matrix-route]) :is(h1,'));
    assert.ok(scoped.includes('[data-matrix-route="CREATE"] .game-payment-stack:has(> .matrix-payment) { display: contents; }'));
    assert.doesNotMatch(scoped, /html\[data-preview-skin|\) :is\(\.game-container/);
  }
});

test('schedule reads separate a missing event from failed transport without inferring registration', () => {
  for (const status of [404, 410]) {
    assert.equal(scheduleReadState({ status, error: {}, data: null }), 'empty');
  }
  for (const status of [null, 401, 403, 429, 500, 503]) {
    assert.equal(scheduleReadState({ status, error: {}, data: null }), 'error');
  }
  assert.equal(scheduleReadState({ status: 200, error: {}, data: null }), 'error');
  assert.equal(scheduleReadState({ status: 200, error: null, data: null }), 'empty');
  assert.equal(scheduleReadState({ status: 200, error: null, data: { id: 'event' } }), null);
});

test('calendar requires one public SERVICE cost in minor units and never assumes a trial or booking price', () => {
  const service = { id: 'public', type: 'SERVICE', cost: 615025, trialCost: 50000 };
  const label = (payload: unknown) => trainingSchedulePrice(payload, 'group');
  assert.equal(publicTrainingCost([service], 'group'), 615025);
  assert.equal(publicTrainingCost([service], ''), null);
  assert.equal(publicTrainingCost([{ ...service, exerciseId: 'other' }], 'group'), null);
  assert.equal(label([service]), '6 150,25 ₽ · льготы при записи');
  assert.equal(label({ content: [{ ...service, exerciseId: 'group', cost: 725000 }] }), '7 250 ₽ · льготы при записи');
  for (const patch of [{ id: '' }, { type: 'SUBSCRIPTION' }, { exerciseId: 'other' }, { currency: 'USD' },
    { cost: 0 }, { cost: -1 }, { cost: 1.1 }, { cost: Infinity }, { cost: '5800' }, { cost: null }]) {
    assert.equal(publicTrainingCost([{ ...service, ...patch }], 'group'), null);
    assert.equal(label([{ ...service, ...patch }]), null);
  }
  for (const payload of [null, [], [service, service], { items: [service], total: 3 }, { items: [service], hasMore: true }]) {
    assert.equal(publicTrainingCost(payload, 'group'), null);
    assert.equal(label(payload), null);
  }
});

test('full events require positive capacity and never replace existing places or pending payments', () => {
  const none: TournamentRegistrationState = {
    status: 'NONE', canCancel: false, canRegister: false, message: null, waitlistNumber: null, placeNumber: null,
  };
  assert.equal(fullEvent('FULL', 4, 4, none), true);
  assert.equal(fullEvent('FULL', 5, 4, { ...none, canRegister: true }), true);
  for (const status of ['AVAILABLE', 'CANCELLED', 'CLOSED', undefined]) {
    assert.equal(fullEvent(status, 4, 4, none), false);
  }
  for (const capacity of [null, 0, -1, 0.5, 5, Infinity]) assert.equal(fullEvent('FULL', 4, capacity, none), false);
  assert.equal(fullEvent('FULL', NaN, 4, none), false);
  assert.equal(fullEvent('FULL', 4, 4, null), false);
  const existing: Partial<TournamentRegistrationState>[] = [
    { status: 'REGISTERED' }, { status: 'WAITLIST' }, { status: 'PAYMENT_PENDING' },
    { bookingId: 'original' }, { paymentUrl: 'pending' }, { paymentExpiresAt: 'unverified' },
    { canCancel: true }, { placeNumber: 1 }, { waitlistNumber: 1 },
  ];
  for (const fields of existing) assert.equal(fullEvent('FULL', 4, 4, { ...none, ...fields }), false);
});

test('display price on a full event must belong to its own unambiguous checkout', () => {
  const checkout: TournamentVivaCheckout = {
    profile: null, exercise: { id: 'target' }, studioId: null, customPricing: null,
    oneTimes: [tariff], subscriptions: [], clientSubscriptions: [], purchasedProducts: [],
  };
  assert.equal(fullEventPrice(checkout, 'target'), tariff.cost);
  assert.equal(fullEventPrice(checkout, 'different'), null);
  assert.equal(fullEventPrice(null, 'target'), null);
  assert.equal(fullEventPrice({ ...checkout, tariffErrors: ['unavailable'] }, 'target'), null);
  for (const oneTimes of [[], [tariff, tariff], [pass], [{ ...tariff, cost: 0 }],
    [{ ...tariff, raw: { exerciseId: 'other' } }], [{ ...tariff, raw: { currency: 'USD' } }]]) {
    assert.equal(fullEventPrice({ ...checkout, oneTimes }, 'target'), null);
  }
});

test('guest price is from the event service, never from catalogue or client subscriptions', () => {
  const product: TournamentVivaProduct = { ...tariff, type: 'SUBSCRIPTION', id: 'public-plan', source: 'subscription', cost: 800000 };
  const checkout: TournamentVivaCheckout = {
    profile: null, exercise: { id: 'event' }, studioId: null, customPricing: null,
    oneTimes: [tariff], subscriptions: [product, { ...product, id: 'another' }, { ...product, id: 'third' }],
    clientSubscriptions: [], purchasedProducts: [],
  };
  assert.equal(guestEventPrice(checkout, 'event'), tariff.cost);
  assert.equal(guestEventPrice(checkout, 'other'), null);
  assert.equal(guestEventPrice(null, 'event'), null);
  assert.equal(guestEventPrice({ ...checkout, oneTimes: [] }, 'event'), null);
  assert.equal(guestEventPrice({ ...checkout, clientSubscriptions: [pass] }, 'event'), null);
  assert.equal(guestEventPrice({ ...checkout, purchasedProducts: [pass] }, 'event'), null);
  for (const candidate of [pass, { ...product, raw: { clientSubscriptionId: 'owned' } },
    { ...product, lk1MoneyDiscountCandidate: true }]) {
    assert.equal(guestEventPrice({ ...checkout, subscriptions: [candidate] }, 'event'), null);
  }
});

test('private event catalog is separate from the exact tariff and purchased visit', () => {
  const service = { ...tariff, raw: { id: tariff.id, productType: 'SERVICE', cost: tariff.cost } };
  const offer: TournamentVivaProduct = { ...tariff, id: 'catalog', type: 'SUBSCRIPTION', source: 'subscription',
    raw: { id: 'catalog', type: 'GROUP', cost: tariff.cost } };
  const checkout = { exercise: { id: 'event' }, profile: { id: 'actor' }, verifiedExerciseId: 'event',
    privateCatalogVerified: true, oneTimes: [service], subscriptions: [offer],
    purchasedProducts: [pass], clientSubscriptions: [pass] } as TournamentVivaCheckout;
  const products = [service, offer];
  const match = ordinaryTariff(eventTariffs(checkout, 'event', products), checkout.clientSubscriptions);
  assert.equal(match?.tariff, service);
  assert.equal(match?.pass, pass);
  assert.equal(match?.amountMinor, service.cost);
  assert.equal(rejectEventCheckout(checkout), false);
  assert.equal(rejectEventCheckout({ ...checkout, clientSubscriptions: [{ ...pass, raw: { clientId: 'actor' } }] }), false);
  for (const extra of [{ clientId: 'other' }, { client: { id: 'other' } }, { clientSubscription: { clientId: 'other' } },
    { clientId: 'actor', subscription: { clientId: 'other' } }]) {
    const foreign = { ...pass, raw: { ...pass.raw as object, ...extra } };
    for (const subscriptions of [[], [offer]]) {
      const current = { ...checkout, subscriptions, purchasedProducts: [foreign], clientSubscriptions: [foreign] };
      assert.equal(rejectEventCheckout(current), true);
      assert.deepEqual(eventTariffs(current, 'event', [service, ...subscriptions]), []);
    }
  }
  assert.deepEqual(eventTariffs(checkout, 'other', products), []);
  assert.deepEqual(eventTariffs(checkout, 'event', [offer]), []);
  for (const change of [{ privateCatalogVerified: undefined }, { verifiedExerciseId: 'other' },
    { profile: null }, { tariffErrors: ['failed'] }, { purchasedProducts: [offer] },
    { clientSubscriptions: [] }, { subscriptions: [offer, offer] }, { oneTimes: [service, service] }]) {
    assert.deepEqual(eventTariffs({ ...checkout, ...change }, 'event', products), []);
  }
  for (const raw of [{ clientSubscriptionId: 'instance' }, { clientId: 'actor' }, { productId: 'other' },
    { exerciseId: 'other' }, { currency: 'USD' }, { cost: 0 }, { discountPrice: 1 }, { id: 'foreign' }]) {
    for (const index of [0, 1]) {
      const rows = products.map((p, i) => i === index ? { ...p, raw: { ...p.raw as object, ...raw } } : p);
      assert.deepEqual(eventTariffs({ ...checkout, oneTimes: [rows[0]], subscriptions: [rows[1]] }, 'event', rows), []);
    }
  }
  for (const privateCatalogVerified of [undefined, false]) {
    const incomplete = { ...checkout, subscriptions: [], privateCatalogVerified };
    assert.equal(rejectEventCheckout(incomplete), privateCatalogVerified === false);
    assert.deepEqual(eventTariffs(incomplete, 'event', [service]), []);
  }
  assert.deepEqual(eventTariffs({ ...checkout, subscriptions: [] }, 'event', [service]), [service]);
});

test('registered event requires the same confirmed private booking and cannot replace a payment or waitlist', () => {
  const valid: TournamentRegistrationState = { status: 'REGISTERED', bookingId: 'booking', canCancel: true,
    canRegister: false, message: null, waitlistNumber: null, placeNumber: 3 };
  assert.equal(registeredEvent(valid, valid), true);
  assert.equal(registeredEvent(valid, null), false);
  assert.equal(registeredEvent(valid, { ...valid }), false);
  assert.equal(registeredEvent(null, null), false);
  for (const change of [{ status: 'WAITLIST' }, { status: 'PAYMENT_PENDING' }, { status: 'NONE' },
    { bookingId: '' }, { bookingId: ' ' }, { bookingId: null }, { paymentUrl: 'pending' },
    { paymentExpiresAt: 'pending' }, { waitlistNumber: 1 }, { canCancel: false } ] as const) {
    const row = { ...valid, ...change };
    assert.equal(registeredEvent(row, row), false);
  }
});

test('a failed private read or contradictory NONE cannot open another registration', () => {
  const none: TournamentRegistrationState = { status: 'NONE', bookingId: null, canCancel: false,
    canRegister: true, message: null, waitlistNumber: null, placeNumber: null };
  const clean = { status: 200, error: null, data: none };
  assert.equal(registrationReadFailed(clean), false);
  assert.equal(registrationReadFailed(null), true);
  assert.equal(registrationReadFailed({ ...clean, status: 206 }), true);
  assert.equal(registrationReadFailed({ ...clean, error: {} }), true);
  assert.equal(registrationReadFailed({ ...clean, data: null }), true);
  for (const change of [{ bookingId: 'original' }, { paymentExpiresAt: 'pending' }, { paymentUrl: 'pending' },
    { canCancel: true }, { placeNumber: 1 }, { waitlistNumber: 1 }]) {
    assert.equal(registrationReadFailed({ ...clean, data: { ...none, ...change } }), true);
  }
  for (const status of ['REGISTERED', 'WAITLIST', 'PAYMENT_PENDING'] as const) {
    assert.equal(registrationReadFailed({ ...clean, data: { ...none, status, bookingId: 'original' } }), false);
  }
});
