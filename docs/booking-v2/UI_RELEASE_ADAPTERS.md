# BOOKING V2 · frontend adapters for LK1

Status: source candidate. This packet does not change a route, feature flag,
provider call, payment, booking, deployment or production state by itself.

## Approved visual target

- Booking preview: `20261117-02000ad7` (PR #339, head `02000ad70`), skin `lk2`.
- The preview replaces only checkout regions in existing LK1 screens; it does
  not own the event lists, creation wizard, auth or payment handlers.
- Therefore the release seam is: **existing screen state and handlers → adapter
  → shared method picker**. The adapter must not evaluate prices or discounts.

## Route map

| Route | Existing LK1 screen / handler | Adapter | Independent flag |
| --- | --- | --- | --- |
| CREATE | `GamesPage.tsx`: `handleCreateSubmit`, `handleSplitGamePay`, `handleMasterServicePay`, `splitSubscriptionPaymentOptions` | `createGameMethods` | `VITE_LK1_BOOKING_V2_CREATE=1` |
| JOIN | `GamesPage.tsx`: `handleSplitJoinCurrentUserFromDetails`, `handleLeaveCurrentUserFromDetails`; PR #449 already wires this surface | `joinBookingMethods`, `resolveJoinGameView` | `VITE_LK1_BOOKING_V2_JOIN=1` |
| GROUP | `GroupSchedulePage.tsx`: `completeRegistration`, `ownedSubscriptions`, `ownedOneTimes`, `purchasableProducts` | `groupBookingMethods` | `VITE_LK1_BOOKING_V2_GROUP=1` |
| TOURNAMENT | `TournamentSignupPage.tsx`: `completeVivaRegistration`, `purchasableSubscriptionProducts`, `checkout.clientSubscriptions` | `tournamentBookingMethods` | `VITE_LK1_BOOKING_V2_TOURNAMENT=1` |

The master flag `VITE_LK1_BOOKING_V2=1` enables all four. A per-route flag
enables one route only, so each route can be accepted and released separately.

## Reused mechanics

- **Payment / booking**: the adapter returns the exact `TournamentVivaProduct`
  (group/tournament) or a typed `CreateGameMethod`/`JoinGameMethod` action; the
  existing handler still creates the transaction, booking and payment URL.
- **Discounts / promo**: the host passes its already filtered
  `purchasableProducts` (including tournament discount products) or its
  `purchasableProducts` for group. The adapter never recalculates a percentage,
  base or final price. Host-built promo/discount products keep their `priceLabel`.
- **Subscriptions / owned packs**: the host passes `ownedSubscriptions` and
  `ownedOneTimes` after its existing eligibility checks. They are rendered as
  “included” methods, not as a new purchase.
- **LEVEL**: the adapter accepts only an existing `BookingLevelDecision`.
  `unknown` never blocks; `denied` blocks with the server reason. The adapter
  does not query LEVEL or duplicate its rules.
- **Server price**: an unknown one-time price is not selectable. A subscription
  quote is selectable only when the host says `priceState === "available"`
  (JOIN) or does not report a blocking state (CREATE).

## Integration points

### GROUP

Pass the lists the screen already computes:

```tsx
const methods = groupBookingMethods({
  ownedSubscriptions,
  ownedOneTimes,
  purchasableProducts,
  level: knownLevelDecision, // optional, existing decision only
});
```

Then render `<BookingMethodPicker route="group" ... />` in place of the
`tournament-signup-payment-options` block and call
`completeRegistration(selectedTraining, checkout, method.product)` on confirm.
Keep the existing promo-code and subscription-purchase branches outside or
extend the picker with those methods; do not drop them.

### TOURNAMENT

```tsx
const methods = tournamentBookingMethods({
  ownedSubscriptions: checkout?.clientSubscriptions ?? [],
  purchasableProducts: purchasableSubscriptionProducts,
  level: knownLevelDecision,
});
```

Call `completeVivaRegistration(checkout, method.product)` on confirm. Preserve
the existing promo-only, Resident Day, discount and pending-payment branches.

### CREATE

```tsx
const { methods, loading, error } = createGameMethods({
  paymentMode, // "self" | "split"
  shareAmountMinor,
  courtAmountMinor,
  subscriptions: splitSubscriptionPaymentOptions,
  subscriptionsLoading: splitSubscriptionsLoading,
  subscriptionsError: splitSubscriptionsError,
  level: knownLevelDecision,
});
```

On confirm, dispatch the existing path:

- `method.product.kind === "subscription"` →
  `handleSplitGamePay("subscription", subscriptionId)`;
- `one_time` / `share` → `handleSplitGamePay(...)`;
- `one_time` / `court` → `handleMasterServicePay()`.

### JOIN

Use `resolveJoinGameView` for choose / awaiting-payment / leave-only and
`joinBookingMethods` for the choose state. The existing PR #449 component
(`StorefrontJoinCheckout`) is the reference implementation and should be
preferred over a second UI. On confirm call
`handleSplitJoinCurrentUserFromDetails(method.kind, subscriptionId?)`; never
show a local “paid” state.

## Route-ready components

| Component | Input | Existing handler to call from `onConfirm` |
| --- | --- | --- |
| `GroupBookingCheckout` | host-filtered `ownedSubscriptions`, `ownedOneTimes`, `purchasableProducts` | `completeRegistration(selectedTraining, checkout, product)` |
| `TournamentBookingCheckout` | `checkout.clientSubscriptions`, `purchasableSubscriptionProducts` | `completeVivaRegistration(checkout, product)` |
| `CreateGameCheckout` | `paymentMode`, share/court minor amounts, subscription options, `canProceed` | existing create dispatcher |
| `JoinBookingCheckout` | the `StorefrontJoinInput` fields | `handleSplitJoinCurrentUserFromDetails` / pay / leave |

Each component renders loading, error, empty and unavailable states. The host keeps
the auth, LEVEL, promo, capacity and payment guards; the component does not duplicate
them.

## Files

- `src/components/booking-v2/types.ts` — route-independent contract.
- `src/components/booking-v2/money.ts` — minor-unit parsing/formatting and selection.
- `src/components/booking-v2/checkoutMethods.ts` — shared group/tournament product mapping.
- `src/components/booking-v2/group.ts`, `tournament.ts`, `create.ts`, `join.ts` — route adapters.
- `src/components/booking-v2/BookingMethodPicker.tsx` — accessible picker with loading/error/empty states.
- `src/components/booking-v2/GroupBookingCheckout.tsx`, `TournamentBookingCheckout.tsx`, `CreateGameCheckout.tsx`, `JoinBookingCheckout.tsx` — route-ready wrappers.
- `src/components/booking-v2/booking-v2.css` — scoped styles, mobile-safe.
- `src/components/booking-v2/flags.ts` — independent route flags.
- `scripts/tests/bookingV2Adapters.test.ts` — pure adapter checks.

## Open before a route can be enabled

1. **GROUP**: the existing screen also renders promo-code and subscription-purchase
   branches. They must be represented as adapter methods or kept outside the
   picker; otherwise enabling the flag would hide them.
2. **TOURNAMENT**: promo-only products, Resident Day and the pending-payment
   branch are outside the current adapter contract and must be preserved.
3. **CREATE**: confirm the three dispatch branches against the current
   `handleCreateSubmit` guard order; do not pre-empt its auth/level checks.
4. **JOIN**: PR #449 is still open. Reuse it rather than duplicating its
   split-join attempt journal and unknown-outcome guard.
5. Independent acceptance by Hermes of the exact integrated branch. This packet
   has local source checks only; no browser, provider or production proof.

## Local checks

```sh
node --experimental-strip-types --test scripts/tests/bookingV2Adapters.test.ts
./node_modules/.bin/tsc -p tsconfig.app.json --noEmit --pretty false
```