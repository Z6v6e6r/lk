import test from 'node:test';
import { ORBIT_PRODUCT_ID } from '../../src/consts/subscriptionProductIds.ts';
import { orbitEventInstanceIds } from '../../src/utils/groupSubscriptionDiscount.ts';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registrationReadFailed, registeredEvent, eventTariffs, rejectEventCheckout, fullEvent, fullEventPrice, guestEventPrice, ordinaryTariff, ordinaryQuote, tournamentOffers } from '../../src/components/booking-matrix/nativeQuote.ts';
import { tournamentPayment } from '../../src/components/booking-matrix/tournamentPayment.ts';
import { eventSubscriptionUrl, friendsTournamentDirection } from '../../src/components/booking-matrix/subscriptionOffers.ts';
import { bookingButtonText, offerNotice, defaultPaymentOption, orderSummary } from '../../src/components/booking-matrix/bookingCheckout.ts';
import { purchasePickerOption, recommendedPurchaseChoice } from '../../src/components/booking-matrix/purchaseChoices.ts';
import { publicTrainingCost, trainingSchedulePrice } from '../../src/components/booking-matrix/trainingSchedulePrice.ts';
import { scheduleReadState } from '../../src/components/booking-matrix/scheduleState.ts';
import { scopeBookingSkin } from '../../src/components/booking-matrix/scopeBookingSkin.ts';
import type { TournamentRegistrationState, TournamentVivaCheckout, TournamentVivaProduct } from '../../src/utils/tournamentSignupApi.ts';

test('purchase notices point back to the selected event without promising a seat', () => {
  for (const kind of ['residency', 'subscription'] as const) {
    assert.match(offerNotice('tournament', kind), /Место не бронируется.*вернитесь к турниру/);
    assert.match(offerNotice('training', kind), /вернитесь к тренировке/);
  }
});

const tariff: TournamentVivaProduct = { id: 'tariff', source: 'one-time', type: 'SERVICE', name: 'Разовое участие',
  cost: 122550, visitsTotal: null, raw: {} };
const pass: TournamentVivaProduct = { ...tariff, id: 'instance', source: 'client-subscription',
  type: 'SUBSCRIPTION', name: 'Энергия 5', visitsTotal: 5,
  raw: { visitsLeft: 2, clientSubscriptionId: 'instance', productId: 'dfa72adf-233b-4285-8d69-e5eab4234fbe' } };

const tournamentQuote = {
  kind: 'TOURNAMENT_SUBSCRIPTION_DISCOUNT_V1' as const, status: 'AVAILABLE' as const, actorClientId: 'player',
  exerciseId: 'tour', startsAt: '2026-12-16T18:00:00+03:00', durationMinutes: 120,
  subscriptionId: 'friend', subscriptionName: 'Дружба 2.0', productId: tariff.id,
  discountPercent: 50, basePriceMinor: 122550, amountMinor: 61275, evaluatedAt: 1000, expiresAt: 46000,
};
const tournamentInput = {
  products: [tariff], owned: [], discounts: [tournamentQuote], ownerKey: 'player', eventKey: 'tour',
  startsAt: tournamentQuote.startsAt, durationMinutes: 120, compare: true, register: async () => {},
};

test('Orbit never reappears as an unpriced visit, including when Viva withdraws permission', () => {
  const orbit = { ...tournamentQuote, subscriptionId: 'orbit-1', subscriptionName: 'Орбита',
    appliedSubscriptionProductId: ORBIT_PRODUCT_ID, freeMinutes: 60, paidMinutes: 60, amountMinor: 30638 };
  const denied = { ...orbit, subscriptionId: 'orbit-2', status: 'UNAVAILABLE' as const, amountMinor: null };
  const ids = orbitEventInstanceIds([orbit, denied, tournamentQuote]);
  assert.deepEqual([...ids], ['orbit-1', 'orbit-2']);
  assert.deepEqual([...orbitEventInstanceIds([], [pass,
    { id: 'orbit-3', raw: { product: { id: ORBIT_PRODUCT_ID } } }])], ['orbit-3']);
  const panel = tournamentPayment({ ...tournamentInput, discounts: [orbit], compare: false });
  assert.ok(panel);
  const choice = panel.quote.options.find(item => item.kind === 'subscription');
  assert.equal(choice?.amount, 306.38);
  assert.equal(choice?.paidMinutes, 60);
});

test('tournament method picker retains exact quotes and separates a zero-price storefront link from booking', async () => {
  const submitted: TournamentVivaProduct[] = [];
  const other = { ...tournamentQuote, subscriptionId: 'second', discountPercent: 30, amountMinor: 85785 };
  const panel = tournamentPayment({ ...tournamentInput, discounts: [other, tournamentQuote],
    register: async product => { submitted.push(product); } })!;
  assert.equal(submitted.length, 0);
  assert.equal(defaultPaymentOption(panel.quote.options)?.amount, 612.75);
  assert.deepEqual(panel.quote.options.filter(o => o.mode === 'offer').map(o => o.amount), [0]);
  assert.deepEqual(Object.keys(panel.actions), ['subscription:book', 'subscription:book:1']);
  await panel.actions['subscription:book:1']();
  assert.equal(submitted[0].tournamentDiscountQuote, other);
  await panel.actions['subscription:book']();
  assert.equal(submitted[1].tournamentDiscountQuote, tournamentQuote);
  assert.equal(submitted[1].cost, 61275);
});

test('tournament picker shows residency beside another plan and preselects the lowest confirmed amount', async () => {
  const resident = { ...tournamentQuote, subscriptionId: 'res', subscriptionName: 'Резидентство',
    fprV5QuoteDigest: 'sha256:' + 'a'.repeat(64), fprV5OperationId: 'fixture' };
  for (const other of [tournamentQuote, { ...tournamentQuote, discountPercent: 100, amountMinor: 0 },
    { ...tournamentQuote, discountPercent: 30, amountMinor: 85785 }]) {
    const sent: TournamentVivaProduct[] = [];
    const panel = tournamentPayment({ ...tournamentInput, discounts: [other, resident],
      register: async product => { sent.push(product); } })!;
    const choices = panel.quote.options.filter(row => row.kind === 'subscription' && row.mode === 'book');
    assert.equal(choices.length, 2);
    const best = other.amountMinor <= resident.amountMinor ? other : resident;
    assert.equal(defaultPaymentOption(panel.quote.options)?.subscriptionName, best.subscriptionName);
    assert.equal(sent.length, 0);
    await panel.actions['subscription:book']();
    await panel.actions['subscription:book:1']();
    assert.equal(sent[0].tournamentDiscountQuote, best);
    assert.equal(sent[1].tournamentDiscountQuote, best === other ? resident : other);
  }
});

test('tournament options distinguish free, partial, pass and FPR and reject conflicting source data', async () => {
  const free = { ...tournamentQuote, discountPercent: 100, amountMinor: 0 };
  const partial = { ...tournamentQuote, freeMinutes: 60, paidMinutes: 60, amountMinor: 30638 };
  const fpr = { ...tournamentQuote, fprV5QuoteDigest: 'sha256:' + 'a'.repeat(64), fprV5OperationId: 'quote' };
  for (const [row, benefit] of [[free, 'free-event'], [partial, 'partial-hour'], [fpr, 'discount']] as const) {
    const panel = tournamentPayment({ ...tournamentInput, discounts: [row], compare: false })!;
    assert.equal(defaultPaymentOption(panel.quote.options)?.benefit, benefit);
    assert.equal(panel.quote.options.some(o => o.mode === 'offer'), false);
  }
  const ordinary = tournamentPayment({ ...tournamentInput, discounts: [], owned: [pass] })!;
  assert.deepEqual(Object.keys(ordinary.actions).sort(), ['full:book', 'pass:book']);
  const zero = { ...tournamentQuote, subscriptionId: pass.id, discountPercent: 0, amountMinor: tariff.cost! };
  const mixed = tournamentPayment({ ...tournamentInput, owned: [pass], discounts: [zero, tournamentQuote] })!;
  assert.deepEqual(Object.keys(mixed.actions).sort(), ['pass:book', 'subscription:book']);
  const sent: TournamentVivaProduct[] = [];
  const noBenefit = tournamentPayment({ ...tournamentInput, discounts: [zero], owned: [pass],
    register: async product => { sent.push(product); } })!;
  assert.deepEqual(noBenefit.quote.options.map(option => option.kind), ['full', 'pass']);
  await noBenefit.actions['full:book']();
  await noBenefit.actions['pass:book']();
  assert.equal(sent[0], tariff);
  assert.equal(sent[1], pass);
  for (const change of [{ ownerKey: 'other' }, { eventKey: 'other' }, { startsAt: '' }, { durationMinutes: 60 },
    { products: [] }, { products: [tariff, tariff] }, { discounts: [free, free] },
    { discounts: [{ ...tournamentQuote, amountMinor: 0 }] },
    { discounts: [{ ...tournamentQuote, productId: 'other' }] }]) {
    assert.equal(tournamentPayment({ ...tournamentInput, ...change }), null);
  }
});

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

test('event storefront adds only two-hour Friendship for a verified Friends exercise', () => {
  const standard = 'https://padlhub.ru/sub_hab?plans=ra-boost,ra';
  const league = standard + ',friendship-two-hours';
  const link = (directionId: number, typeId: number, eventKey = 'event') => eventSubscriptionUrl({
    verifiedExerciseId: 'event', exercise: { id: 'event', name: 'Лига', directionId, typeId },
  }, eventKey);
  assert.equal(link(5278, 839), league);
  assert.equal(link(5280, 1013), league);
  assert.equal(link(2617, 839), standard);
  assert.equal(link(3685, 605), standard);
  assert.equal(link(5278, 1013), standard);
  assert.equal(link(5278, 839, 'other'), standard);
  assert.equal(eventSubscriptionUrl(null, null), standard);
});

test('runtime contains no simulator, user-controlled eligibility, implicit checkout or mock success', () => {
  const root = new URL('../../src/components/booking-matrix/', import.meta.url);
  for (const file of readdirSync(root).filter(name => /\.tsx?$/.test(name))) {
    assert.doesNotMatch(readFileSync(new URL(file, root), 'utf8'),
      /location\.search|URLSearchParams|setRegistered|setPurchased|setPassRemaining|createPreviewOrder|apiCreate|startCheckout\(\s*['"]|PREVIEW_|\/dev\/booking-preview/);
  }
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

import { markBooking, unresolvedBooking, uncertainBooking } from '../../src/components/booking-matrix/bookingAttempt.ts';

test('uncertain attempts cannot be replayed and stay scoped to the original event and owner', () => {
  for (const result of [{status:409,error:{raw:{outcome:"UNKNOWN"}}},{status:503},{status:null},{status:202}]) {
    assert.equal(uncertainBooking(result), true);
  }
  assert.equal(uncertainBooking({status:409,error:{}}), false);
  assert.equal(uncertainBooking({status:202,pendingVisit:{}}), false);
  markBooking('a','1',true);
  assert.ok(unresolvedBooking('a','1'));
  assert.ok(!unresolvedBooking('b','1') && !unresolvedBooking('a','2'));
  markBooking('a','1',false);
  assert.ok(!unresolvedBooking('a','1'));
});

import { groupPayment } from '../../src/components/booking-matrix/groupPayment.ts';
import { paymentOptionKey } from '../../src/components/booking-matrix/purchaseChoices.ts';

function trainingPayment() {
  const startsAt = '2026-12-14T10:00:00+03:00';
  const evaluatedAt = Date.parse(startsAt) - 3600000;
  const service = { ...tariff, cost: 550000, raw: { id: tariff.id, productType: 'SERVICE', cost: 550000 } };
  const friend = { ...pass, id: 'friend', name: 'Дружба 2.0', raw: { clientSubscriptionId: 'friend' } };
  const checkout = { exercise: { id: 'training', timeFrom: startsAt }, profile: { id: 'actor' }, verifiedExerciseId: 'training',
    privateCatalogVerified: true, oneTimes: [service], subscriptions: [],
    purchasedProducts: [friend], clientSubscriptions: [friend] } as TournamentVivaCheckout;
  const calls: [TournamentVivaProduct, string | undefined][] = [];
  const input: Parameters<typeof groupPayment>[0] = {
    checkout, eventKey: 'training', startsAt, durationMinutes: 60, directionId: 100, products: [service], owned: [],
    discounts: [{ kind: 'GROUP_TRAINING_SUBSCRIPTION_DISCOUNT_V1', subscriptionName: friend.name, subscriptionId: friend.id,
      exerciseId: 'training', productId: service.id, actorClientId: 'actor', startsAt, durationMinutes: 60, evaluatedAt,
      expiresAt: evaluatedAt + 45000, status: 'AVAILABLE', discountPercent: 50, basePriceMinor: 550000, amountMinor: 275000 }],
    promo: null, register: async (product, code) => { calls.push([product, code]); },
  };
  return { input, calls, service };
}

test('GROUP uses the same cheaper service for a visit, a discounted booking and a one-time payment', async () => {
  for (const reverse of [false, true]) {
    const { input, calls, service } = trainingPayment();
    const make = (id: string, cost: number, trialCost: number) => ({ ...service, id, cost,
      raw: { id, cost, trialCost, productType: 'SERVICE' } });
    const regular = make('regular', 440000, 1);
    const promo = make('promo', 380000, 50000);
    input.products = input.checkout.oneTimes = reverse ? [promo, regular] : [regular, promo];
    assert.equal(groupPayment(input), null, 'a stale quote cannot bind to the new tariff');
    for (const [discountPercent, amountMinor] of [[100, 0], [50, 190000]]) {
      const quote = { ...input.discounts[0], productId: promo.id, basePriceMinor: promo.cost, discountPercent, amountMinor };
      input.discounts = [quote];
      const panel = groupPayment(input)!;
      const selected = defaultPaymentOption(panel.quote.options)!;
      assert.equal(selected.kind, 'subscription');
      assert.equal(selected.amount, amountMinor / 100);
      await panel.actions[paymentOptionKey(selected)]();
      assert.equal(calls.at(-1)![0].groupDiscountQuote, quote);
      await panel.actions['full:book']();
      assert.equal(calls.at(-1)![0], promo);
    }
    assert.equal(groupPayment({ ...input, products: [promo] }), null);
    assert.deepEqual(eventTariffs({ ...input.checkout, purchasedProducts: [], clientSubscriptions: [] },
      input.eventKey, input.products), []);
    assert.equal(groupPayment({ ...input, checkout: { ...input.checkout, privateCatalogVerified: false } }), null);
  }
});

test('GROUP binds the displayed Friendship discount, full price, promo and pass to distinct native actions', async () => {
  const { input, calls, service } = trainingPayment();
  input.checkout.clientSubscriptions.push(pass);
  input.checkout.purchasedProducts.push(pass);
  input.owned.push(pass);
  const panel = groupPayment(input)!;
  const selected = defaultPaymentOption(panel.quote.options)!;
  assert.equal(bookingButtonText(selected).replace(/\s/g, ''), 'Записатьсяза2750₽');
  assert.equal(selected.subscriptionName, 'Дружба 2.0');
  assert.equal(orderSummary(selected)?.total, 2750);
  assert.deepEqual(panel.quote.purchaseChoices, []);
  await panel.actions[paymentOptionKey(selected)]();
  assert.equal(calls[0][0].groupDiscountQuote, input.discounts[0]);
  assert.equal(calls[0][0].cost, 275000);
  assert.equal(calls[0][0].id, 'friend');
  assert.equal(calls[0][1], undefined);

  input.promo = { code: 'TEST', clientId: 'actor', exerciseId: 'training',
    previewsByProductId: { tariff: { sumMinor: 550000, discountMinor: 330000, toPayMinor: 220000, raw: {} } } };
  const next = groupPayment(input)!;
  assert.notEqual(panel.key, next.key);
  for (const option of next.quote.options) {
    const key = paymentOptionKey(option);
    assert.equal(option.amount, new Map([['promo:book', 2200], ['full:book', 5500],
      ['subscription:book', 2750], ['pass:book', 0]]).get(key));
    await next.actions[key]();
    const [product, code] = calls.at(-1)!;
    assert.equal(code, option.promo ? 'TEST' : undefined);
    if (option.kind === 'subscription') assert.equal(product.groupDiscountQuote, input.discounts[0]);
    else assert.equal(product, option.kind === 'pass' ? pass : service);
  }
  assert.equal(calls.length, 5);
  input.promo.clientId = 'other';
  assert.equal(groupPayment(input), null);
});

test('GROUP accepts a standalone server quote but never ignores conflicting rights or special conditions', () => {
  const { input } = trainingPayment();
  assert.equal(groupPayment({ ...input, discounts: [] }), null);
  assert.equal(groupPayment({ ...input, directionId: 6538 }), null);
  assert.equal(groupPayment({ ...input, discounts: [...input.discounts, ...input.discounts] }), null);
  input.checkout.clientSubscriptions = input.checkout.purchasedProducts = [];
  assert.equal(groupPayment(input)?.quote.options.length, 2);
  const [discount] = input.discounts;
  for (const change of [{ actorClientId: 'other' }, { exerciseId: 'other' }, { productId: 'other' }, { amountMinor: 1 },
    { basePriceMinor: 500000 }, { durationMinutes: 90 }, { startsAt: '2026-12-14T10:30:00+03:00' },
    { freeMinutes: 30, paidMinutes: 30, amountMinor: 1 }, { discountPercent: 100, amountMinor: 1 },
    { discountPercent: 50, amountMinor: 0 }, { status: 'LIMIT_USED' }, { status: 'UNAVAILABLE' }]) {
    assert.equal(groupPayment({ ...input, discounts: [{ ...discount, ...change }] }), null);
  }
  input.discounts.push({ ...discount, subscriptionId: 'better', amountMinor: 220000, discountPercent: 60 });
  assert.equal(defaultPaymentOption(groupPayment(input)!.quote.options)?.amount, 2200);
  input.checkout.privateCatalogVerified = false;
  assert.equal(groupPayment(input), null);
});

test('GROUP retains every confirmed instance, chooses the lowest amount and submits only the selected quote', async () => {
  const { input, calls } = trainingPayment();
  const [friend] = input.discounts;
  const ra = { ...friend, subscriptionId: 'ra', subscriptionName: 'РА', discountPercent: 100, amountMinor: 0,
    freeMinutes: 0, paidMinutes: 60 };
  const academy = { ...ra, subscriptionId: 'academy', subscriptionName: 'Академия' };
  const other = { ...friend, subscriptionId: 'other', subscriptionName: 'Спорт', discountPercent: 30, amountMinor: 385000 };
  const partial = { ...friend, subscriptionId: 'partial', freeMinutes: 30, paidMinutes: 30, amountMinor: 137500 };
  const court = { ...partial, kind: 'GROUP_TRAINING_COURT_COPAY_V1' as const, subscriptionId: 'court',
    discountPercent: 0, amountMinor: 100000, chargeableHours: 1, hourlyCourtPriceMinor: 400000, perHourMinor: 100000 };
  input.discounts.push(ra, other, academy, partial, court);
  input.promo = { code: 'TEST', clientId: 'actor', exerciseId: 'training',
    previewsByProductId: { tariff: { sumMinor: 550000, discountMinor: 330000, toPayMinor: 220000, raw: {} } } };
  const panel = groupPayment(input)!;
  const selected = defaultPaymentOption(panel.quote.options)!;
  assert.equal(bookingButtonText(selected), 'Записаться бесплатно');
  assert.equal(selected.subscriptionName, 'Академия');
  assert.equal(selected.benefit, 'free-event');
  assert.equal(orderSummary(selected)?.total, 0);
  assert.equal(groupPayment({ ...input, discounts: [...input.discounts].reverse() })?.key, panel.key);
  const rows = panel.quote.options.filter(option => option.kind === 'subscription');
  assert.deepEqual(rows.map(row => row.amount), [0, 0, 1000, 1375, 2750, 3850]);
  assert.deepEqual(rows.map(row => row.discountPercent), [100, 100, 0, 50, 50, 30]);
  assert.equal(rows[2].chargeableHours, 1);
  assert.equal(rows[3].paidMinutes, 30);
  assert.equal(new Set(rows.map(paymentOptionKey)).size, rows.length);
  for (const row of rows) await panel.actions[paymentOptionKey(row)]();
  assert.deepEqual(calls.map(([item]) => item.groupDiscountQuote), [academy, ra, court, partial, friend, other]);
  assert.ok(calls.every(([item, code]) => item.lk1MoneyDiscountCandidate && item.cost === item.groupDiscountQuote?.amountMinor
    && item.id === item.groupDiscountQuote?.subscriptionId && code === undefined));
  assert.notEqual(groupPayment({ ...input, discounts: [friend, ra] })?.key, panel.key);
});

test('GROUP separates zero discounts, unavailable instances and eligible owned visits from free quotes', async () => {
  const { input, calls } = trainingPayment();
  const zero = { ...input.discounts[0], discountPercent: 0, amountMinor: 550000 };
  const weekly = { ...pass, id: 'legacy', name: 'РА пробная неделя', raw: { id: 'legacy', visitsLeft: 2 } };
  const denied = { ...weekly, id: 'denied', raw: { clientSubscriptionId: 'denied' } };
  input.checkout.clientSubscriptions.push(weekly, pass, denied);
  input.checkout.purchasedProducts.push(weekly, pass, denied);
  input.discounts.push({ ...zero, subscriptionId: weekly.id }, { ...zero, subscriptionId: pass.id },
    { ...zero, subscriptionId: 'unowned' });
  input.unavailableIds = new Set([denied.id]);
  input.owned.push(weekly, pass);
  const panel = groupPayment(input)!;
  assert.equal(defaultPaymentOption(panel.quote.options)?.amount, 2750);
  assert.deepEqual(panel.quote.options.map(row => row.benefit), [undefined, undefined, 'discount', 'visit']);
  const visit = panel.quote.options.at(-1)!;
  assert.equal(visit.amount, null);
  await panel.actions[paymentOptionKey(visit)]();
  assert.equal(calls[0][0], weekly);
  assert.equal(groupPayment({ ...input, owned: [...input.owned, denied] }), null);
  assert.equal(groupPayment({ ...input, unavailableIds: new Set(['friend']) }), null);
});

test('GROUP without plans compares three prices but only the original full tariff can book', async () => {
  const { input, calls, service } = trainingPayment();
  input.checkout.clientSubscriptions = input.checkout.purchasedProducts = [];
  input.discounts = [];
  assert.deepEqual(groupPayment(input)!.quote.options.map(paymentOptionKey), ['full:book']);
  input.openOffer = () => assert.fail('merely comparing offers must not navigate');
  const panel = groupPayment(input)!;
  assert.deepEqual(panel.quote.options.map(option => [paymentOptionKey(option), option.amount]), [
    ['full:book', 5500], ['residency:offer', 2750], ['subscription:offer', 0],
  ]);
  assert.equal(defaultPaymentOption(panel.quote.options), panel.quote.options[0]);
  assert.deepEqual(Object.keys(panel.actions), ['full:book']);
  for (const offer of panel.quote.options.slice(1)) assert.equal(orderSummary(offer), null);
  assert.deepEqual(calls, []);
  await panel.actions['full:book']();
  assert.deepEqual(calls, [[service, undefined]]);
  assert.equal(groupPayment({ ...input, directionId: 6538 }), null);
  assert.equal(groupPayment({ ...input, unavailableIds: new Set(['denied']) })!.quote.options.length, 1);
  assert.deepEqual(groupPayment({ ...input, durationMinutes: 45 })!.quote.options.map(paymentOptionKey),
    ['full:book', 'subscription:offer']);
});

test('GROUP does not replace quoted benefits, visits or promo with offer prices', () => {
  const { input } = trainingPayment();
  input.openOffer = () => {};
  const keys = () => groupPayment(input)!.quote.options.map(paymentOptionKey);
  assert.deepEqual(keys(), ['full:book', 'subscription:book']);
  input.checkout.clientSubscriptions = input.checkout.purchasedProducts = [];
  assert.deepEqual(keys(), ['full:book', 'subscription:book']);
  input.discounts = [];
  input.owned = input.checkout.clientSubscriptions = input.checkout.purchasedProducts = [pass];
  assert.deepEqual(keys(), ['full:book', 'pass:book']);
  input.owned = input.checkout.clientSubscriptions = input.checkout.purchasedProducts = [];
  input.promo = { code: 'TEST', clientId: 'actor', exerciseId: 'training',
    previewsByProductId: { tariff: { sumMinor: 550000, discountMinor: 330000, toPayMinor: 220000, raw: {} } } };
  const panel = groupPayment(input)!;
  assert.equal(defaultPaymentOption(panel.quote.options)?.amount, 2200);
  assert.deepEqual(Object.keys(panel.actions), ['full:book', 'promo:book']);
});

test('GROUP keeps the owned price selected when RA is advertised and never books the offer', () => {
  const { input, calls } = trainingPayment();
  const panel = groupPayment({ ...input, unavailableIds: new Set(['other']), compareRa: true, openOffer: () => assert.fail() })!;
  const offer = panel.quote.options.find(option => option.mode === 'offer')!;
  assert.equal(offer.amount, 0);
  assert.equal(offer.subscriptionPlan, 'ra');
  assert.equal(defaultPaymentOption(panel.quote.options)?.amount, 2750);
  assert.equal(panel.actions[paymentOptionKey(offer)], undefined);
  assert.equal(orderSummary(offer), null);
  assert.deepEqual(calls, []);
});

test('tournament comparisons never book a visit and only show Residency for supported durations', () => {
  for (const minutes of [60, 90, 120]) {
    const offers = tournamentOffers(550000, minutes);
    assert.deepEqual(offers.map(row => row.amount), [2750, 0]);
    assert.equal(defaultPaymentOption(offers), undefined);
    for (const offer of offers) {
      assert.equal(offer.mode, 'offer');
      assert.equal(orderSummary(offer), null);
    }
  }
  assert.equal(tournamentOffers(550001, 60)[0].amount, 2750.01);
  assert.deepEqual(tournamentOffers(550000, 180).map(row => row.kind), ['subscription']);
  for (const invalid of [-1, 0, NaN, 0.1]) {
    assert.deepEqual(tournamentOffers(invalid, 60), []);
    assert.deepEqual(tournamentOffers(550000, invalid), []);
  }
});
