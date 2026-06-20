// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePace, PACE } from '../src/pacing.js';

const HOUR = 3600 * 1000;
// A fixed 10-hour window from t=0 makes fractions easy to reason about.
const START = 0;
const END = 10 * HOUR;

/** helper: pace at a given elapsed-hours and used% */
function at(hours, usedPercent) {
  return computePace({ usedPercent, windowStartMs: START, windowEndMs: END, now: hours * HOUR });
}

test('unknown usage => unknown verdict but timing still computed', () => {
  const r = computePace({ usedPercent: null, windowStartMs: START, windowEndMs: END, now: 5 * HOUR });
  assert.equal(r.verdict, PACE.UNKNOWN);
  assert.equal(r.usedPercent, null);
  assert.equal(r.projectedPercent, null);
  assert.equal(r.expectedPercent, 50); // halfway through the window
  assert.equal(r.msToReset, 5 * HOUR);
});

test('ahead of pace: well under the even-pace line', () => {
  const r = at(5, 20); // projected 40%
  assert.equal(r.verdict, PACE.AHEAD);
  assert.equal(r.projectedPercent, 40);
  assert.equal(r.expectedPercent, 50);
  assert.equal(r.remainingPercent, 80);
});

test('on pace: tracking to ~100% at reset', () => {
  const r = at(5, 50); // projected 100%
  assert.equal(r.verdict, PACE.ON);
  assert.equal(r.projectedPercent, 100);
});

test('at risk: trending modestly over', () => {
  const r = at(5, 60); // projected 120%
  assert.equal(r.verdict, PACE.RISK);
  assert.equal(r.projectedPercent, 120);
});

test('likely to run out: trending well over', () => {
  const r = at(5, 80); // projected 160%
  assert.equal(r.verdict, PACE.RUNOUT);
  assert.equal(r.projectedPercent, 160);
  assert.equal(r.runsOutBeforeReset, true);
});

test('exhausted at 100%', () => {
  const r = at(5, 100);
  assert.equal(r.verdict, PACE.EXHAUSTED);
  assert.equal(r.remainingPercent, 0);
});

test('burn rate is percent-per-hour over elapsed time', () => {
  const r = at(5, 50); // 50% over 5h => 10%/h
  assert.equal(r.burnPerHour, 10);
});

test('ETA to 100% lands before reset when over-pacing', () => {
  const r = at(5, 60); // burn 12%/h, 40% remaining => ~3.33h => ~8.33h absolute < 10h
  assert.ok(r.etaExhaustMs !== null);
  assert.ok(r.etaExhaustMs < END, 'eta should be before reset');
  assert.ok(r.etaExhaustMs > 8 * HOUR && r.etaExhaustMs < 8.5 * HOUR);
  assert.equal(r.runsOutBeforeReset, true);
});

test('ETA does NOT precede reset when under-pacing', () => {
  const r = at(5, 30); // burn 6%/h, 70% remaining => ~11.7h => beyond the 10h window
  assert.equal(r.runsOutBeforeReset, false);
});

test('low confidence very early in the window', () => {
  const r = at(0.5, 2); // 5% elapsed
  assert.equal(r.confidence, 'low');
});

test('high confidence past the early window', () => {
  const r = at(5, 20);
  assert.equal(r.confidence, 'high');
});

test('estimated budget hint forces low confidence', () => {
  const r = computePace({ usedPercent: 20, windowStartMs: START, windowEndMs: END, now: 5 * HOUR, baseConfidence: 'low' });
  assert.equal(r.confidence, 'low');
});

test('elapsed fraction clamps to [0,1] for out-of-range now', () => {
  const before = computePace({ usedPercent: 10, windowStartMs: START, windowEndMs: END, now: -HOUR });
  assert.equal(before.elapsedFraction, 0);
  const after = computePace({ usedPercent: 10, windowStartMs: START, windowEndMs: END, now: 20 * HOUR });
  assert.equal(after.elapsedFraction, 1);
  assert.equal(after.msToReset, 0);
});

test('zero elapsed with usage projects to infinity => runout', () => {
  const r = computePace({ usedPercent: 5, windowStartMs: START, windowEndMs: END, now: 0 });
  assert.equal(r.verdict, PACE.RUNOUT);
  assert.equal(r.projectedPercent, null); // Infinity is serialized as null
});
