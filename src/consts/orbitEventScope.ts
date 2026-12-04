/** Exact provider direction/type pairs for the station-scoped Orbit v7 offer. */
export const ORBIT_V7_EVENT_TYPES = {
  open_game: [[4588, 1613]],
  group_training: [
    [2680, 847], [2744, 847], [3935, 847], [5549, 847],
    [3685, 605], [3686, 605], [3687, 605], [5551, 605],
  ],
  tournament: [
    [2617, 839], [3070, 839], [3284, 1013], [5550, 1013],
    [5278, 839], [5280, 1013],
  ],
} as const;

export const ORBIT_V7_DIRECTIONS = [...new Set(Object.values(ORBIT_V7_EVENT_TYPES)
  .flatMap(pairs => pairs.map(([direction]) => direction)))].sort((a, b) => a - b);
