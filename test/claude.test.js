// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  tokensOf,
  extractUsageEvents,
  computeBlocks,
  buildFiveHourWindow,
  buildWeeklyWindow,
  FIVE_HOUR_MS,
  WEEK_MS,
} from '../src/claude.js';
import { PACE } from '../src/pacing.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_000_000_000_000;

function usageLine(timestamp, usage, role = 'assistant') {
  return JSON.stringify({ timestamp, message: { role, model: 'claude-opus-4-8', usage } });
}

test('tokensOf sums input, output, and both cache fields', () => {
  assert.equal(
    tokensOf({ input_tokens: 2, output_tokens: 8, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 }),
    1110
  );
  assert.equal(tokensOf(null), 0);
  assert.equal(tokensOf({}), 0);
});

test('extractUsageEvents parses assistant usage and skips noise', () => {
  const lines = [
    usageLine('2026-06-20T10:00:00Z', { input_tokens: 10, output_tokens: 5 }),
    usageLine('2026-06-20T10:01:00Z', { input_tokens: 0, output_tokens: 0 }), // zero -> skipped
    usageLine('2026-06-20T10:02:00Z', { input_tokens: 1 }, 'user'), // user role -> skipped
    'garbage line',
    '{"message":{"role":"assistant"}}', // no usage -> skipped
  ];
  const events = extractUsageEvents(lines);
  assert.equal(events.length, 1);
  assert.equal(events[0].tokens, 15);
  assert.equal(events[0].model, 'claude-opus-4-8');
});

test('computeBlocks groups within 5h and splits on window/gap', () => {
  const events = [
    { timestampMs: 0, tokens: 10 },
    { timestampMs: 1 * HOUR, tokens: 20 },
    { timestampMs: 4 * HOUR, tokens: 5 },
    { timestampMs: 6 * HOUR, tokens: 7 }, // 6h from start => new block
  ];
  const blocks = computeBlocks(events, FIVE_HOUR_MS);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].tokens, 35);
  assert.equal(blocks[0].count, 3);
  assert.equal(blocks[1].tokens, 7);
});

test('computeBlocks splits on a gap longer than the window', () => {
  const events = [
    { timestampMs: 0, tokens: 1 },
    { timestampMs: 6 * HOUR, tokens: 1 },
  ];
  assert.equal(computeBlocks(events, FIVE_HOUR_MS).length, 2);
});

test('buildFiveHourWindow with a budget yields a percentage + verdict', () => {
  const events = [
    { timestampMs: NOW - 2 * HOUR, tokens: 100_000 },
    { timestampMs: NOW - 1 * HOUR, tokens: 50_000 },
  ];
  const w = buildFiveHourWindow(events, { now: NOW, budget: 1_500_000 });
  assert.equal(w.usedTokens, 150_000);
  assert.equal(w.usedPercent, 10);
  assert.equal(w.messageCount, 2);
  assert.equal(w.isRolling, false);
  assert.equal(w.windowStartMs, NOW - 2 * HOUR);
  assert.equal(w.resetAtMs, NOW - 2 * HOUR + FIVE_HOUR_MS);
  assert.notEqual(w.pace.verdict, PACE.UNKNOWN);
});

test('buildFiveHourWindow without a budget reports tokens but unknown pace', () => {
  const events = [{ timestampMs: NOW - 1 * HOUR, tokens: 50_000 }];
  const w = buildFiveHourWindow(events, { now: NOW, budget: null });
  assert.equal(w.usedPercent, null);
  assert.equal(w.usedTokens, 50_000);
  assert.equal(w.pace.verdict, PACE.UNKNOWN);
});

test('buildFiveHourWindow with no active block reports a fresh empty window', () => {
  const events = [{ timestampMs: NOW - 6 * HOUR, tokens: 999 }]; // block already expired
  const w = buildFiveHourWindow(events, { now: NOW, budget: 1000 });
  assert.equal(w.usedTokens, 0);
  assert.equal(w.windowStartMs, NOW);
});

test('buildWeeklyWindow rolling: sums last 7d, no reset, unknown pace', () => {
  const events = [
    { timestampMs: NOW - 1 * DAY, tokens: 100 },
    { timestampMs: NOW - 10 * DAY, tokens: 999 }, // outside 7d
  ];
  const w = buildWeeklyWindow(events, { now: NOW, budget: 1000, anchorMs: null });
  assert.equal(w.isRolling, true);
  assert.equal(w.resetAtMs, null);
  assert.equal(w.usedTokens, 100);
  assert.equal(w.usedPercent, 10);
  assert.equal(w.pace.verdict, PACE.UNKNOWN);
  assert.equal(w.windowStartMs, NOW - WEEK_MS);
});

test('buildWeeklyWindow rolling over budget => exhausted', () => {
  const events = [{ timestampMs: NOW - 1 * DAY, tokens: 100 }];
  const w = buildWeeklyWindow(events, { now: NOW, budget: 50, anchorMs: null });
  assert.equal(w.pace.verdict, PACE.EXHAUSTED);
});

test('buildWeeklyWindow with an anchor computes a fixed window + real verdict', () => {
  const anchorMs = NOW - 10 * DAY; // one full 7d period elapsed => window started 3d ago
  const events = [
    { timestampMs: NOW - 1 * DAY, tokens: 100 },
    { timestampMs: NOW - 10 * DAY, tokens: 999 }, // before this window
  ];
  const w = buildWeeklyWindow(events, { now: NOW, budget: 1000, anchorMs });
  assert.equal(w.isRolling, false);
  assert.equal(w.usedTokens, 100);
  assert.equal(w.windowStartMs, NOW - 3 * DAY);
  assert.equal(w.resetAtMs, NOW - 3 * DAY + WEEK_MS);
  assert.notEqual(w.pace.verdict, PACE.UNKNOWN);
});
