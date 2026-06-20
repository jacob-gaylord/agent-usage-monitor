// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  tokensOf,
  extractUsageEvents,
  dedupeEvents,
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

function usageLine(timestamp, usage, role = 'assistant', id = null) {
  const message = { role, model: 'claude-opus-4-8', usage };
  if (id) message.id = id;
  return JSON.stringify({ timestamp, message });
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

test('extractUsageEvents collapses repeated records with the same message.id', () => {
  // Claude Code writes several records per assistant message sharing one id; identical
  // usage must be counted once, not summed.
  const lines = [
    usageLine('2026-06-20T10:00:00Z', { input_tokens: 10, output_tokens: 5 }, 'assistant', 'msg_A'),
    usageLine('2026-06-20T10:00:01Z', { input_tokens: 10, output_tokens: 5 }, 'assistant', 'msg_A'),
    usageLine('2026-06-20T10:00:02Z', { input_tokens: 10, output_tokens: 5 }, 'assistant', 'msg_A'),
    usageLine('2026-06-20T10:05:00Z', { input_tokens: 20, output_tokens: 0 }, 'assistant', 'msg_B'),
  ];
  const events = extractUsageEvents(lines);
  assert.equal(events.length, 2);
  assert.equal(events.reduce((s, e) => s + e.tokens, 0), 15 + 20);
});

test('extractUsageEvents keeps the final (largest) usage for a repeated id', () => {
  // Later records for a message can carry slightly higher complete usage; keep the max.
  const lines = [
    usageLine('2026-06-20T10:00:00Z', { input_tokens: 9000, output_tokens: 0 }, 'assistant', 'msg_X'),
    usageLine('2026-06-20T10:00:01Z', { input_tokens: 9000, output_tokens: 0 }, 'assistant', 'msg_X'),
    usageLine('2026-06-20T10:00:02Z', { input_tokens: 9300, output_tokens: 0 }, 'assistant', 'msg_X'),
  ];
  const events = extractUsageEvents(lines);
  assert.equal(events.length, 1);
  assert.equal(events[0].tokens, 9300);
});

test('extractUsageEvents keeps every record that has no message.id', () => {
  const lines = [
    usageLine('2026-06-20T10:00:00Z', { input_tokens: 10, output_tokens: 0 }),
    usageLine('2026-06-20T10:01:00Z', { input_tokens: 20, output_tokens: 0 }),
  ];
  const events = extractUsageEvents(lines);
  assert.equal(events.length, 2);
  assert.equal(events.reduce((s, e) => s + e.tokens, 0), 30);
});

test('dedupeEvents keeps max per id, preserves order, keeps id-less events', () => {
  const input = [
    { id: 'a', timestampMs: 1, tokens: 100, model: null },
    { id: null, timestampMs: 2, tokens: 5, model: null },
    { id: 'a', timestampMs: 3, tokens: 140, model: null }, // larger -> replaces first 'a'
    { id: 'b', timestampMs: 4, tokens: 7, model: null },
    { id: null, timestampMs: 5, tokens: 9, model: null },
  ];
  const out = dedupeEvents(input);
  assert.equal(out.length, 4); // a (max 140), null(5), b(7), null(9)
  assert.deepEqual(out.map((e) => e.tokens), [140, 5, 7, 9]);
});

test('duplicate records do not inflate 5h or weekly token totals', () => {
  // Same message repeated 3x within the active block + within the week.
  const lines = [
    usageLine(new Date(NOW - 1 * HOUR).toISOString(), { input_tokens: 50_000, output_tokens: 0 }, 'assistant', 'dup'),
    usageLine(new Date(NOW - 1 * HOUR + 1000).toISOString(), { input_tokens: 50_000, output_tokens: 0 }, 'assistant', 'dup'),
    usageLine(new Date(NOW - 1 * HOUR + 2000).toISOString(), { input_tokens: 50_000, output_tokens: 0 }, 'assistant', 'dup'),
  ];
  const events = extractUsageEvents(lines);
  const fiveH = buildFiveHourWindow(events, { now: NOW, budget: 500_000 });
  assert.equal(fiveH.usedTokens, 50_000); // not 150_000
  assert.equal(fiveH.usedPercent, 10); // not 30
  const weekly = buildWeeklyWindow(events, { now: NOW, budget: 1_000_000, anchorMs: null });
  assert.equal(weekly.usedTokens, 50_000);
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

test('buildFiveHourWindow with no active block reports idle, not a synthesized reset', () => {
  const events = [{ timestampMs: NOW - 6 * HOUR, tokens: 999 }]; // block already expired
  const w = buildFiveHourWindow(events, { now: NOW, budget: 1000 });
  assert.equal(w.usedTokens, 0);
  assert.equal(w.inactive, true);
  assert.equal(w.resetAtMs, null); // must NOT imply a live reset countdown
  assert.equal(w.windowStartMs, null);
  assert.equal(w.windowEndMs, null);
  assert.equal(w.pace.verdict, PACE.UNKNOWN);
  assert.equal(w.usedPercent, 0); // budget set => 0% used in a (nonexistent) window
});

test('buildFiveHourWindow with no events and no budget is idle with unknown %', () => {
  const w = buildFiveHourWindow([], { now: NOW, budget: null });
  assert.equal(w.inactive, true);
  assert.equal(w.resetAtMs, null);
  assert.equal(w.usedPercent, null);
  assert.equal(w.usedTokens, 0);
});

test('an active block is not flagged inactive and keeps its reset', () => {
  const events = [{ timestampMs: NOW - 1 * HOUR, tokens: 100 }];
  const w = buildFiveHourWindow(events, { now: NOW, budget: 1000 });
  assert.equal(w.inactive, false);
  assert.equal(w.resetAtMs, NOW - 1 * HOUR + FIVE_HOUR_MS);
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
