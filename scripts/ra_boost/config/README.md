# RA Boost configuration profiles

- `disabled.env.example` — safe publication: no sale, no route, no new orders.
- `enabled.env.example` — only after the full release packet gates; replace
  `@terms.json` with the validated single-line snapshot.
- `rollback.env.example` — stop new orders, keep status and existing attempts serviceable.

The storefront build flag (`VITE_SUB_HAB_RA_BOOST_SALE`) and the Node-RED flags are
independent. A card can be visible while new orders stay closed. Never publish
`enabled.env.example` with `NEW_ORDERS_ENABLED=true` before the disabled install and the
approved synthetic/real-account checks.
