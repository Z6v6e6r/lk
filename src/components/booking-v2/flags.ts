import type { BookingRoute } from "./types.ts";

// Per-route flags keep CREATE / JOIN / GROUP / TOURNAMENT independently
// releasable. The master flag enables every route only as an explicit
// all-in rollout; a route flag can enable one surface without touching others.
// Owner: PadlHub LK1. Review/removal: after all four routes are accepted and
// the legacy checkout branches are removed, no later than 2027-03-31.
const env = import.meta.env;

const master = env.VITE_LK1_BOOKING_V2 === "1";

export const BOOKING_V2_ROUTES: Record<BookingRoute, boolean> = {
  create: master || env.VITE_LK1_BOOKING_V2_CREATE === "1",
  join: master || env.VITE_LK1_BOOKING_V2_JOIN === "1",
  group: master || env.VITE_LK1_BOOKING_V2_GROUP === "1",
  tournament: master || env.VITE_LK1_BOOKING_V2_TOURNAMENT === "1",
};