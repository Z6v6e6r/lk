# Recovery for paid split joins

The ordinary participant join previously returned a Viva checkout and relied on the
browser to add it to the game with a subsequent PATCH. If this PATCH lost a race,
the active provider booking still occupied a slot and the user lost the link.
Repeating JOIN could then collide with the existing Viva booking.

The primary legacy public split join can now store one current attempt in
`lk_paid_split_join_checkouts`. The key binds the game's tenant, game, exercise and
the actor verified by Viva's user-token profile. An acknowledged majority-journaled
claim is required before creating the booking. State transitions bind the exact
attempt. The paid transaction request gets its own durable checkpoint before the
provider call. Existing provider price verification remains in the router.

When the invoice is available, the router records the exact checkout and projects
the pending participant into the latest game revision before returning 201 with
`checkoutStored: true`. The two legacy browser entry points use the returned attempt
and leave the existing payment/leave actions in the game card. Neither entry point
issues its own roster PATCH for that response. On a game CAS conflict, the server
rereads and reapplies only the actor's pending payment and waitlist row. Successful
replays reuse the original link, booking, transaction and payment reference.

After a lost transaction acknowledgement, a retry can read the authenticated
actor's complete Viva transaction page and recover a unique transaction bound to
the exact booking and charge. A lost booking acknowledgement or an incomplete,
ambiguous or contradictory provider read remains pending. It does not send another
booking or transaction request. Partial attempts of this kind require reconciliation.
For an existing untracked booking, the complete active Viva booking list blocks
a new booking and returns `SPLIT_JOIN_ACTIVE_BOOKING` without identifying the
orphan booking or returning a checkout URL. Existing orphan bookings require
separate reconciliation.

When recovery first finds an already expired checkout on an active booking, it
projects the exact attempt without a usable link so existing cleanup can process it.
A new generation requires the prior checkout to be terminal at Viva, the exact
booking to be cancelled without any settlement or visit credit, and the actor to
be absent from the live game booking list and active LK roster/payment state.
A client-side timer or an LK `EXPIRED` marker alone cannot open another attempt.
The payment deadline and existing cancellation worker are unchanged.

## Candidate preparation

On a private, freshly verified 147 disk-flow workspace outside Git, run:

```sh
node scripts/patch_live_paid_join_recovery.mjs /absolute/private/workspace /absolute/private/workspace/candidate.flow.json
```

The candidate changes the primary join prepare and split router function nodes and
adds a private Mongo dispatch, two Mongo nodes, and a scoped storage error handler.
The router reuses the active game's Mongo client configuration. Inputs must match
reviewed node hashes. The builder recognizes the reviewed primary router from
147 as of 10 December 2026 and the original pilot preimage. A fresh review is
required when those nodes drift. The candidate
does not alter public game reads, PAY confirmation, split leave or timeout cleanup.

This candidate stays inactive unless `LK_PAID_SPLIT_JOIN_RECOVERY_ENABLED=1`
and `LK_PAID_SPLIT_JOIN_RECOVERY_GAME_IDS` lists the exact game IDs, separated by
commas. There is no wildcard. Select legacy public split games for the pilot.
Unselected games keep their existing path. A selected game is still checked against
the journal if it becomes private; it fails closed until its configuration is resolved.
Admission and projection defer while a membership mutation holds the game.
The projection CAS also checks this lock so that a leave starting between the
read and the write cannot be overwritten. The pilot requires both server flags
`PADLHUB_LEGACY_ROSTER_BRIDGE_ENABLED` and `PADLHUB_LEGACY_ROSTER_PATCH_GUARD_ENABLED`
to be disabled. Either active flag defers checkout admission and projection.
Verify that the paired frontend also has `VITE_LEGACY_ROSTER_BRIDGE_ENABLED`
disabled. A coordinated release must verify existing cleanup behavior,
Mongo replica-set write concern and provider response shapes with an isolated
rehearsal. Public and private games, subscription/create requests, and alternate
tenant flows must not share unreviewed authority. Do not disable the flag or remove a game from
the pilot list while attempts remain: older paths do not consult the journal. Establish a
drain/reconciliation plan before any rollback. Journal inspection is internal;
checkout URLs must not be included in diagnostics or release evidence.

Run the isolated function-path checks with
`node --test scripts/tests/paidSplitJoinRecovery.test.mjs`. The optional
`PAID_JOIN_FIXTURE_FLOW` points at a locally generated private candidate and runs
the same synthetic request/acknowledgement sequence against the composed live
function rather than the repository base. No provider, database or live write
is performed by this test.

## All legacy games on the primary router

The explicit `LK_PAID_SPLIT_JOIN_RECOVERY_SCOPE=all-legacy` with
`LK_PAID_SPLIT_JOIN_RECOVERY_ENABLED=1` selects all public and private legacy
split games on the primary route. The existing private link still resolves the
exact opaque game ID. The server verifies the participant through their Viva
profile and retains the game and actor in the journal. Both existing canonical
roster flags must remain disabled for this release. Subscription bookings and
canonical roster ownership have separate contracts.

In this mode, the durable claim uses tenant, exercise and actor. Two LK games
that point at the same Viva exercise cannot take independent claims. A claim
owned by another game blocks the retry. Existing selected-game claims are
checked before creating a global claim and defer checkout until reconciled.
Resolve these claims before transitioning modes. Do not silently fall back to
the selected or original route after a global claim exists.

Pair the graph with browser assets that handle `checkoutStored` and with an
unpaid cancellation worker pinned to the exact candidate bytes. Before
activation, verify that the two asset manifests point at those assets and that
the primary runtime still uses legacy roster ownership.
