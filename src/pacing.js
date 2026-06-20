// @ts-check
/**
 * Pure pacing engine. No I/O, no clocks read internally — `now` is always passed
 * in so the logic is fully deterministic and unit-testable.
 *
 * The core idea: a usage limit is a budget that is meant to last the whole window
 * (5 hours, or 1 week). If you spend it evenly, you land at exactly 100% right when
 * the window resets. We compare your *actual* spend against that even-pace line and
 * project where you will end up if you keep going at the current rate.
 */

/** Verdict identifiers (stable keys; labels live in PACE_LABELS). */
export const PACE = Object.freeze({
  AHEAD: 'ahead',
  ON: 'on_pace',
  RISK: 'at_risk',
  RUNOUT: 'runout',
  EXHAUSTED: 'exhausted',
  UNKNOWN: 'unknown',
});

export const PACE_LABELS = Object.freeze({
  [PACE.AHEAD]: 'Ahead of pace',
  [PACE.ON]: 'On pace',
  [PACE.RISK]: 'At risk',
  [PACE.RUNOUT]: 'Likely to run out before reset',
  [PACE.EXHAUSTED]: 'Limit reached',
  [PACE.UNKNOWN]: 'Pace unknown',
});

/**
 * Thresholds applied to the *projected* end-of-window percentage (i.e. where you
 * will be at reset if you keep the current burn rate). Tuned so that:
 *  - finishing with comfortable headroom  -> ahead of pace
 *  - tracking to use ~all of the budget    -> on pace
 *  - trending modestly over                -> at risk
 *  - trending well over                    -> likely to run out
 */
export const PACE_THRESHOLDS = Object.freeze({
  ahead: 85, // projected <= 85%  => ahead of pace
  on: 102, // projected <= 102% => on pace (small grace around 100)
  risk: 135, // projected <= 135% => at risk; above => likely to run out
});

const HOUR_MS = 3600 * 1000;

/** clamp a number to [min, max]. */
function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

/**
 * Compute a pacing assessment for one usage window.
 *
 * @param {object} input
 * @param {number|null} input.usedPercent  0..100, or null if unknown (cannot derive a verdict).
 * @param {number} input.windowStartMs     epoch ms when the current window began.
 * @param {number} input.windowEndMs       epoch ms when the window resets.
 * @param {number} input.now               epoch ms "now".
 * @param {'high'|'low'} [input.baseConfidence]  caller hint (e.g. estimated budgets => 'low').
 * @returns {{
 *   verdict: string, label: string, usedPercent: number|null, remainingPercent: number|null,
 *   expectedPercent: number, projectedPercent: number|null, elapsedFraction: number,
 *   burnPerHour: number|null, msToReset: number, etaExhaustMs: number|null,
 *   runsOutBeforeReset: boolean, confidence: 'high'|'low', explanation: string
 * }}
 */
export function computePace({
  usedPercent,
  windowStartMs,
  windowEndMs,
  now,
  baseConfidence = 'high',
}) {
  const totalMs = Math.max(1, windowEndMs - windowStartMs);
  const elapsedFraction = clamp((now - windowStartMs) / totalMs, 0, 1);
  const expectedPercent = round1(elapsedFraction * 100);
  const msToReset = Math.max(0, windowEndMs - now);

  // Without a known percentage we cannot judge pace, but the timing facts still hold.
  if (usedPercent === null || usedPercent === undefined || Number.isNaN(usedPercent)) {
    return {
      verdict: PACE.UNKNOWN,
      label: PACE_LABELS[PACE.UNKNOWN],
      usedPercent: null,
      remainingPercent: null,
      expectedPercent,
      projectedPercent: null,
      elapsedFraction,
      burnPerHour: null,
      msToReset,
      etaExhaustMs: null,
      runsOutBeforeReset: false,
      confidence: 'low',
      explanation:
        'No usage percentage available for this window, so a pace verdict cannot be computed.',
    };
  }

  const used = clamp(usedPercent, 0, Number.POSITIVE_INFINITY);
  const remainingPercent = round1(Math.max(0, 100 - used));
  const elapsedHours = (elapsedFraction * totalMs) / HOUR_MS;
  const burnPerHour = elapsedHours > 0 ? round2(used / elapsedHours) : null;

  // Projected usage at reset if the current rate holds.
  let projectedPercent;
  if (elapsedFraction <= 0) {
    projectedPercent = used > 0 ? Number.POSITIVE_INFINITY : 0;
  } else {
    projectedPercent = round1(used / elapsedFraction);
  }

  // ETA to hitting 100% at the current burn rate.
  let etaExhaustMs = null;
  if (burnPerHour && burnPerHour > 0 && used < 100) {
    etaExhaustMs = Math.round(now + (remainingPercent / burnPerHour) * HOUR_MS);
  }
  const runsOutBeforeReset =
    used >= 100 || (etaExhaustMs !== null && etaExhaustMs < windowEndMs);

  // Early in a window the projection is noisy; flag low confidence.
  const confidence =
    baseConfidence === 'low' || elapsedFraction < 0.1 ? 'low' : 'high';

  let verdict;
  if (used >= 100) {
    verdict = PACE.EXHAUSTED;
  } else if (projectedPercent === Number.POSITIVE_INFINITY) {
    verdict = PACE.RUNOUT;
  } else if (projectedPercent <= PACE_THRESHOLDS.ahead) {
    verdict = PACE.AHEAD;
  } else if (projectedPercent <= PACE_THRESHOLDS.on) {
    verdict = PACE.ON;
  } else if (projectedPercent <= PACE_THRESHOLDS.risk) {
    verdict = PACE.RISK;
  } else {
    verdict = PACE.RUNOUT;
  }

  return {
    verdict,
    label: PACE_LABELS[verdict],
    usedPercent: round1(used),
    remainingPercent,
    expectedPercent,
    projectedPercent:
      projectedPercent === Number.POSITIVE_INFINITY ? null : projectedPercent,
    elapsedFraction,
    burnPerHour,
    msToReset,
    etaExhaustMs,
    runsOutBeforeReset,
    confidence,
    explanation: explain({
      verdict,
      used: round1(used),
      expectedPercent,
      projectedPercent,
      confidence,
    }),
  };
}

function explain({ verdict, used, expectedPercent, projectedPercent, confidence }) {
  const proj =
    projectedPercent === Number.POSITIVE_INFINITY
      ? '100%+'
      : `${projectedPercent}%`;
  const base = `Used ${used}% with ${expectedPercent}% of the window elapsed; at this rate you project to ${proj} by reset.`;
  const tail = {
    [PACE.AHEAD]: 'Comfortably under the even-pace line.',
    [PACE.ON]: 'Tracking to use roughly the full budget by reset.',
    [PACE.RISK]: 'Trending over the budget — ease off to be safe.',
    [PACE.RUNOUT]: 'On track to hit the cap before the window resets.',
    [PACE.EXHAUSTED]: 'This limit is already exhausted.',
  }[verdict];
  const conf = confidence === 'low' ? ' (low confidence — early in the window or estimated budget).' : '';
  return `${base} ${tail}${conf}`;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}
function round2(n) {
  return Math.round(n * 100) / 100;
}
