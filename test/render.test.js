// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowSubfigure, renderWindow } from '../public/render.js';

/** Minimal window fixture matching the snapshot shape the API returns. */
function win(over = {}) {
  return {
    key: 'fiveHour',
    label: '5-hour',
    usedPercent: null,
    usedTokens: null,
    budgetTokens: null,
    expired: false,
    isRolling: false,
    messageCount: 0,
    windowStartMs: 0,
    windowEndMs: 10,
    resetAtMs: 10,
    pace: { verdict: 'on_pace', label: 'On pace', remainingPercent: null, expectedPercent: 50 },
    ...over,
  };
}

test('known-% window surfaces remaining % even without a token budget (Codex case)', () => {
  const w = win({ usedPercent: 12, pace: { ...win().pace, remainingPercent: 88, verdict: 'ahead' } });
  assert.equal(windowSubfigure(w), '88% remaining');
});

test('budgeted window shows both remaining % and token detail', () => {
  const w = win({
    usedPercent: 14.7,
    usedTokens: 44_000_000,
    budgetTokens: 300_000_000,
    pace: { ...win().pace, remainingPercent: 85.3, verdict: 'at_risk' },
  });
  assert.equal(windowSubfigure(w), '85.3% remaining · 44.0M / 300.0M tokens');
});

test('remaining % falls back to 100 − used when pace omits remainingPercent', () => {
  const w = win({ usedPercent: 40, pace: { ...win().pace, remainingPercent: null } });
  assert.equal(windowSubfigure(w), '60% remaining');
});

test('unknown-% window shows no subfigure (token total is already the main figure)', () => {
  const w = win({ usedPercent: null, usedTokens: 26_000_000 });
  assert.equal(windowSubfigure(w), '');
});

test('expired window does not imply a live remaining %', () => {
  assert.equal(windowSubfigure(win({ usedPercent: 12, expired: true })), '');
  const withBudget = win({ usedPercent: 12, expired: true, usedTokens: 5, budgetTokens: 100 });
  assert.equal(windowSubfigure(withBudget), '5 / 100 tokens (last known)');
});

test('inactive window shows availability, not a live remaining %', () => {
  const idle = win({ usedPercent: 0, inactive: true, resetAtMs: null, windowStartMs: null, windowEndMs: null });
  assert.equal(windowSubfigure(idle), ''); // no budget => nothing implied
  const idleBudget = win({ usedPercent: 0, inactive: true, usedTokens: 0, budgetTokens: 100_000_000, resetAtMs: null });
  assert.equal(windowSubfigure(idleBudget), '0 / 100.0M tokens available');
});

test('renderWindow on an idle window shows "no active block" and no reset countdown', () => {
  const idle = win({ usedPercent: 0, inactive: true, resetAtMs: null, windowStartMs: null, windowEndMs: null });
  const html = renderWindow(idle);
  assert.match(html, /no active block/);
  assert.doesNotMatch(html, /resets in/);
  assert.match(html, /data-reset=""/); // empty data-reset => the live ticker won't touch it
});

test('renderWindow embeds the remaining % for a known-% window (guards the property bug)', () => {
  const html = renderWindow(win({ usedPercent: 12, pace: { ...win().pace, remainingPercent: 88, verdict: 'ahead' } }));
  assert.match(html, /88% remaining/);
  assert.match(html, /12<\/span><span class="unit">%/); // used % still shown
});
