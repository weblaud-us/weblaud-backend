/**
 * Server-side port of the calculator arithmetic in
 * weblaud-site/app/lib/calculator.ts.
 *
 * It is duplicated on purpose: submitted estimates are recomputed here from the
 * live config so a tampered payload can never dictate the price we store and
 * email. Both copies are pinned by specs asserting the same fixture outputs —
 * change one, change the other.
 */

export interface RateOptionLike {
  id: string;
  title: string;
  desc?: string;
  weeks: number;
  costMultiplier: number;
}

export interface TimelineSpeedLike {
  id: string;
  label: string;
  multiplier: number;
  desc?: string;
  weeksOffset?: number;
}

export interface CalculatorConfigLike {
  baseCost: number;
  rangeSpreadPct?: number;
  roundToNearest?: number;
  projectTypes: RateOptionLike[];
  features: RateOptionLike[];
  timelineSpeeds: TimelineSpeedLike[];
}

export interface EstimateSelection {
  projectTypeId: string;
  featureIds: string[];
  speedId: string;
}

export interface EstimateResult {
  totalWeeks: number;
  costMin: number;
  costMax: number;
  projectType?: RateOptionLike;
  features: RateOptionLike[];
  speed?: TimelineSpeedLike;
}

/**
 * Mirrors the typical planning window on the public site. Store the full
 * indicative duration so work above the window can be flagged for review.
 */
export const TIMELINE_BOUNDS = { min: 4, typicalMax: 14 } as const;
export const EARLIER_SPEED_ID = 'expedited';

const DEFAULT_RANGE_SPREAD_PCT = 0.28;
const DEFAULT_ROUND_TO_NEAREST = 500;

function snap(amount: number, increment: number): number {
  if (!Number.isFinite(increment) || increment <= 0) return Math.round(amount);
  return Math.round(amount / increment) * increment;
}

export function estimateProject(
  config: CalculatorConfigLike,
  selection: EstimateSelection,
): EstimateResult {
  const projectType =
    config.projectTypes.find((p) => p.id === selection.projectTypeId) ??
    config.projectTypes[0];
  // Preserve the order the admin configured them in, and drop unknown ids.
  const features = config.features.filter((f) =>
    selection.featureIds.includes(f.id),
  );

  const featureWeeks = features.reduce((acc, f) => acc + (f.weeks || 0), 0);
  const featureCostMultiplier = features.reduce(
    (acc, f) => acc + (f.costMultiplier || 0),
    0,
  );

  const scopeWeeks = (projectType?.weeks ?? 0) + featureWeeks;
  const weeksAtSpeed = (option?: TimelineSpeedLike) =>
    Math.max(
      TIMELINE_BOUNDS.min,
      Math.round((scopeWeeks + (option?.weeksOffset ?? 0)) * 10) / 10,
    );
  const standardSpeed =
    config.timelineSpeeds.find(({ id }) => id === 'standard') ??
    config.timelineSpeeds.find(({ id }) => id !== EARLIER_SPEED_ID);
  const availableSpeeds = config.timelineSpeeds.filter((option) => {
    if (option.id !== EARLIER_SPEED_ID) return true;
    if (!standardSpeed) return false;
    const earlierWeeks = weeksAtSpeed(option);
    return earlierWeeks <= TIMELINE_BOUNDS.typicalMax &&
      earlierWeeks < weeksAtSpeed(standardSpeed);
  });
  const speed =
    availableSpeeds.find(({ id }) => id === selection.speedId) ??
    (selection.speedId === EARLIER_SPEED_ID ? standardSpeed : undefined) ??
    availableSpeeds[0];
  const totalWeeks = weeksAtSpeed(speed);

  const increment = config.roundToNearest ?? DEFAULT_ROUND_TO_NEAREST;
  const spread = config.rangeSpreadPct ?? DEFAULT_RANGE_SPREAD_PCT;

  const rawCost =
    config.baseCost *
    (projectType?.costMultiplier ?? 1) *
    (1 + featureCostMultiplier) *
    (speed?.multiplier ?? 1);

  const costMin = snap(rawCost, increment);
  const costMax = snap(costMin * (1 + spread), increment);

  return { totalWeeks, costMin, costMax, projectType, features, speed };
}
