// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractLatestRateLimits, toWindow } from '../src/codex.js';
import { PACE } from '../src/pacing.js';

function rlLine(timestamp, primaryPct, secondaryPct, plan = 'pro') {
  return JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { total_tokens: 1 } },
      rate_limits: {
        limit_id: 'codex',
        primary: { used_percent: primaryPct, window_minutes: 300, resets_at: 1781759067 },
        secondary: { used_percent: secondaryPct, window_minutes: 10080, resets_at: 1782345867 },
        plan_type: plan,
      },
    },
  });
}

test('extractLatestRateLimits picks the newest reading', () => {
  const lines = [
    rlLine('2026-06-18T01:00:00.000Z', 5, 1),
    rlLine('2026-06-18T04:00:00.000Z', 12, 2), // newest
    rlLine('2026-06-18T02:00:00.000Z', 8, 1),
  ];
  const r = extractLatestRateLimits(lines);
  assert.ok(r);
  assert.equal(r.rateLimits.primary.used_percent, 12);
  assert.equal(r.plan, 'pro');
  assert.equal(r.timestampMs, Date.parse('2026-06-18T04:00:00.000Z'));
});

test('extractLatestRateLimits ignores malformed and unrelated lines', () => {
  const lines = [
    'not json at all',
    '{"timestamp":"2026-06-18T00:00:00Z","payload":{"type":"agent_message","text":"hi"}}',
    '',
    rlLine('2026-06-18T03:00:00.000Z', 9, 3),
  ];
  const r = extractLatestRateLimits(lines);
  assert.ok(r);
  assert.equal(r.rateLimits.primary.used_percent, 9);
});

test('extractLatestRateLimits returns null when no rate limits present', () => {
  const lines = ['{"timestamp":"2026-06-18T00:00:00Z","payload":{"type":"agent_message"}}'];
  assert.equal(extractLatestRateLimits(lines), null);
});

test('toWindow maps a live window with a real verdict', () => {
  const now = 1_000_000_000_000;
  const win = { used_percent: 40, window_minutes: 300, resets_at: Math.floor(now / 1000) + 3600 };
  const w = toWindow('fiveHour', win, now);
  assert.equal(w.usedPercent, 40);
  assert.equal(w.expired, false);
  assert.equal(w.label, '5-hour');
  assert.notEqual(w.pace.verdict, PACE.UNKNOWN);
  assert.equal(w.resetAtMs, win.resets_at * 1000);
});

test('toWindow flags an already-reset window as expired with unknown pace', () => {
  const now = 1_000_000_000_000;
  const win = { used_percent: 40, window_minutes: 300, resets_at: Math.floor(now / 1000) - 3600 };
  const w = toWindow('fiveHour', win, now);
  assert.equal(w.expired, true);
  assert.equal(w.pace.verdict, PACE.UNKNOWN);
  assert.equal(w.usedPercent, 40); // last-known value preserved
});

test('toWindow returns null for a missing window', () => {
  assert.equal(toWindow('weekly', null, Date.now()), null);
});
