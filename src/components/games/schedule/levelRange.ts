export const LEVELS = ["D", "D+", "C", "C+", "B", "B+", "A"] as const;
const LEVEL_QUARTERS = ["₁", "₂", "₃", "₄"] as const;
export const QUARTERS_PER_LEVEL = LEVEL_QUARTERS.length;
// Revisit some ranges so each tap moves just one edge by one step.
const SINGLE_LEVEL_RANGES = [
  [1, 4],
  [2, 4],
  [3, 4],
  [3, 3],
  [2, 3],
  [2, 2],
  [1, 2],
  [1, 1],
  [1, 2],
  [1, 3],
  [2, 3],
  [2, 4],
  [3, 4],
  [4, 4],
  [3, 4],
  [2, 4],
] as const;
type Level = (typeof LEVELS)[number];
export type LevelDisplay = { readonly level: Level; readonly step?: number };
export type LevelRangeDisplay = readonly [LevelDisplay] | readonly [LevelDisplay, LevelDisplay];
export type QuarterRange = {
  readonly from: number;
  readonly to: number;
  readonly restoreFrom: boolean;
  readonly restoreTo: boolean;
  readonly singleLevelStep: number;
};

export function quarterDisplay(quarter: number): LevelDisplay {
  return {
    level: LEVELS[Math.floor(quarter / QUARTERS_PER_LEVEL)]!,
    step: (quarter % QUARTERS_PER_LEVEL) + 1,
  };
}

export function quarterRangeDisplay({ from, to }: QuarterRange): LevelRangeDisplay {
  const lower = quarterDisplay(from);
  const upper = quarterDisplay(to);
  if (from === to) return [lower];
  const startsAtFirstStep = lower.step === 1;
  const endsAtLastStep = upper.step === QUARTERS_PER_LEVEL;
  if (lower.level === upper.level) {
    return startsAtFirstStep && endsAtLastStep ? [{ level: lower.level }] : [lower, upper];
  }
  return [
    startsAtFirstStep ? { level: lower.level } : lower,
    endsAtLastStep ? { level: upper.level } : upper,
  ];
}

export function levelDisplayText({ level, step }: LevelDisplay) {
  return step === undefined ? level : `${level}${LEVEL_QUARTERS[step - 1]}`;
}

export function changeQuarterRange(range: QuarterRange, index: number): QuarterRange {
  const first = index * QUARTERS_PER_LEVEL;
  const last = first + QUARTERS_PER_LEVEL - 1;
  if (last < range.from) return { ...range, from: first, restoreFrom: false, singleLevelStep: 0 };
  if (first > range.to) return { ...range, to: last, restoreTo: false, singleLevelStep: 0 };
  if (first <= range.from && last >= range.to) {
    const singleLevelStep = (range.singleLevelStep + 1) % SINGLE_LEVEL_RANGES.length;
    const [from, to] = SINGLE_LEVEL_RANGES[singleLevelStep]!;
    return {
      from: first + from - 1,
      to: first + to - 1,
      restoreFrom: from === QUARTERS_PER_LEVEL,
      restoreTo: to === 1,
      singleLevelStep,
    };
  }
  if (first <= range.from) {
    const from = range.from + (range.restoreFrom ? -1 : 1);
    return {
      ...range,
      from,
      restoreFrom: from === last || (range.restoreFrom && from > first),
    };
  }
  if (last >= range.to) {
    const to = range.to + (range.restoreTo ? 1 : -1);
    return {
      ...range,
      to,
      restoreTo: to === first || (range.restoreTo && to < last),
    };
  }
  return { from: first, to: last, restoreFrom: false, restoreTo: false, singleLevelStep: 0 };
}

export function wholeLevels(min: number, max: number): QuarterRange {
  return {
    from: min * QUARTERS_PER_LEVEL,
    to: (max + 1) * QUARTERS_PER_LEVEL - 1,
    restoreFrom: false,
    restoreTo: false,
    singleLevelStep: 0,
  };
}

// LK1 still uses whole grades for settings. Only a narrower selection needs
// precise metadata. D+ is a grade in its own right, not division 2 of D.
export function scheduleRatingMetadata(range: QuarterRange) {
  const lower = quarterDisplay(range.from);
  const upper = quarterDisplay(range.to);
  if (lower.step === 1 && upper.step === QUARTERS_PER_LEVEL) return {};
  return {
    ratingRangePrecise: {
      minGrade: lower.level,
      minLevel: lower.step,
      maxGrade: upper.level,
      maxLevel: upper.step,
      minLabel: lower.level + " " + lower.step,
      maxLabel: upper.level + " " + upper.step,
      touched: true,
    },
  };
}
