// @ts-check
import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { computePace, PACE, PACE_LABELS } from './pacing.js';

/**
 * Claude Code does NOT persist the 5-hour / weekly rate-limit percentages that the
 * in-app /usage dialog shows (those come from API headers and aren't written to disk).
 * What it DOES persist is per-message token usage in transcript JSONL files under
 * ~/.claude/projects/<encoded-path>/<session>.jsonl. So we reconstruct usage from
 * token counts over rolling windows (the approach ccusage popularized):
 *   - 5-hour: the active "session block" (starts at first activity, lasts 5h).
 *   - weekly: rolling 7-day total (or a fixed window if you configure a reset anchor).
 * A percentage + pace verdict is only produced when you supply plan token budgets in
 * config.json; otherwise we report raw token usage and clearly say the % is unknown.
 */

export const FIVE_HOUR_MS = 5 * 3600 * 1000;
export const WEEK_MS = 7 * 24 * 3600 * 1000;

/** Total tokens attributed to one message's usage object (input+output+cache). */
export function tokensOf(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  return (
    (usage.input_tokens || 0) +
    (usage.output_tokens || 0) +
    (usage.cache_creation_input_tokens || 0) +
    (usage.cache_read_input_tokens || 0)
  );
}

/**
 * Collapse repeated records for the same assistant message into one. Claude Code writes
 * multiple transcript records per assistant message (one per content block / streaming
 * chunk), each carrying the same `message.id`. Some carry identical `usage`; the final
 * record can carry slightly higher (complete) usage. Summing them all over-counts tokens
 * by ~2x in practice, inflating used %, remaining %, and pace verdicts.
 *
 * We keep one event per `message.id`, choosing the record with the MOST tokens (the final,
 * complete usage). Records without an id can't be matched, so they are all kept. Pure.
 *
 * @param {{ id: string|null, timestampMs: number, tokens: number, model: string|null }[]} events
 * @returns {{ id: string|null, timestampMs: number, tokens: number, model: string|null }[]}
 */
export function dedupeEvents(events) {
  /** @type {Map<string, number>} id -> index into result */
  const indexById = new Map();
  const result = [];
  for (const e of events) {
    if (e.id == null) {
      result.push(e);
      continue;
    }
    const existing = indexById.get(e.id);
    if (existing === undefined) {
      indexById.set(e.id, result.length);
      result.push(e);
    } else if (e.tokens > result[existing].tokens) {
      // Same message seen again with larger (final) usage — replace, keep position.
      result[existing] = e;
    }
  }
  return result;
}

/**
 * Parse transcript JSONL lines into usage events. Pure: no I/O. Repeated records for the
 * same assistant `message.id` are deduplicated (see {@link dedupeEvents}).
 * @param {string[]} lines
 * @returns {{ id: string|null, timestampMs: number, tokens: number, model: string|null }[]}
 */
export function extractUsageEvents(lines) {
  /** @type {{id:string|null, timestampMs:number, tokens:number, model:string|null}[]} */
  const events = [];
  for (const line of lines) {
    if (!line || line.indexOf('"usage"') === -1) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const msg = obj?.message;
    const usage = msg?.usage;
    if (!usage) continue;
    if (msg.role && msg.role !== 'assistant') continue;
    const ts = Date.parse(obj?.timestamp ?? '');
    if (Number.isNaN(ts)) continue;
    const tokens = tokensOf(usage);
    if (tokens <= 0) continue;
    events.push({ id: msg.id ?? null, timestampMs: ts, tokens, model: msg.model ?? null });
  }
  return dedupeEvents(events);
}

/**
 * Group time-ordered events into 5-hour activity blocks (ccusage-style). A new block
 * starts when an event is >= blockMs after the block start, or after a gap >= blockMs.
 * @param {{timestampMs:number, tokens:number}[]} events
 * @param {number} blockMs
 * @returns {{startMs:number, endMs:number, lastMs:number, tokens:number, count:number}[]}
 */
export function computeBlocks(events, blockMs = FIVE_HOUR_MS) {
  const sorted = [...events].sort((a, b) => a.timestampMs - b.timestampMs);
  const blocks = [];
  let cur = null;
  for (const e of sorted) {
    if (
      !cur ||
      e.timestampMs - cur.startMs >= blockMs ||
      e.timestampMs - cur.lastMs >= blockMs
    ) {
      cur = { startMs: e.timestampMs, endMs: e.timestampMs + blockMs, lastMs: e.timestampMs, tokens: 0, count: 0 };
      blocks.push(cur);
    }
    cur.tokens += e.tokens;
    cur.count += 1;
    cur.lastMs = e.timestampMs;
  }
  return blocks;
}

function pctFromTokens(tokens, budget) {
  if (!budget || budget <= 0) return null;
  return (tokens / budget) * 100;
}

/**
 * Build the 5-hour window snapshot from events.
 * @param {{timestampMs:number, tokens:number}[]} events
 * @param {{now:number, budget:number|null}} opts
 */
export function buildFiveHourWindow(events, { now, budget }) {
  const blocks = computeBlocks(events, FIVE_HOUR_MS);
  const active = blocks.find((b) => b.startMs <= now && now < b.startMs + FIVE_HOUR_MS);

  // No active block: a 5-hour window only exists once you send a message, and Claude
  // Code doesn't tell us when the next one starts. Don't synthesize a fresh window with
  // a fake "resets in 5h" countdown — present it honestly as idle/unknown instead.
  if (!active) {
    const usedPercent = pctFromTokens(0, budget);
    return {
      key: 'fiveHour',
      label: '5-hour',
      usedPercent,
      usedTokens: 0,
      budgetTokens: budget ?? null,
      budgetEstimated: budget != null,
      messageCount: 0,
      windowStartMs: null,
      windowEndMs: null,
      resetAtMs: null,
      isRolling: false,
      inactive: true,
      pace: {
        verdict: PACE.UNKNOWN,
        label: PACE_LABELS[PACE.UNKNOWN],
        usedPercent,
        remainingPercent: usedPercent != null ? Math.max(0, 100 - usedPercent) : null,
        expectedPercent: 0,
        projectedPercent: null,
        elapsedFraction: 0,
        burnPerHour: null,
        msToReset: 0,
        etaExhaustMs: null,
        runsOutBeforeReset: false,
        confidence: 'low',
        explanation:
          'No active 5-hour block. The window starts when you next use Claude Code; nothing is currently counting against the limit.',
      },
    };
  }

  const windowStartMs = active.startMs;
  const windowEndMs = windowStartMs + FIVE_HOUR_MS;
  const usedTokens = active.tokens;
  const usedPercent = pctFromTokens(usedTokens, budget);
  return {
    key: 'fiveHour',
    label: '5-hour',
    usedPercent,
    usedTokens,
    budgetTokens: budget ?? null,
    budgetEstimated: budget != null,
    messageCount: active.count,
    windowStartMs,
    windowEndMs,
    resetAtMs: windowEndMs,
    isRolling: false,
    inactive: false,
    pace: computePace({ usedPercent, windowStartMs, windowEndMs, now, baseConfidence: 'low' }),
  };
}

/**
 * Build the weekly window snapshot. With an anchor we compute the fixed current week
 * window; without one we report a rolling 7-day total and leave pace unknown.
 * @param {{timestampMs:number, tokens:number}[]} events
 * @param {{now:number, budget:number|null, anchorMs:number|null}} opts
 */
export function buildWeeklyWindow(events, { now, budget, anchorMs }) {
  let windowStartMs;
  let windowEndMs;
  let isRolling;
  let resetAtMs;
  if (anchorMs != null && !Number.isNaN(anchorMs)) {
    const periods = Math.floor((now - anchorMs) / WEEK_MS);
    windowStartMs = anchorMs + periods * WEEK_MS;
    windowEndMs = windowStartMs + WEEK_MS;
    resetAtMs = windowEndMs;
    isRolling = false;
  } else {
    windowStartMs = now - WEEK_MS;
    windowEndMs = now;
    resetAtMs = null;
    isRolling = true;
  }

  let usedTokens = 0;
  let messageCount = 0;
  for (const e of events) {
    if (e.timestampMs >= windowStartMs && e.timestampMs <= (isRolling ? now : windowEndMs)) {
      usedTokens += e.tokens;
      messageCount += 1;
    }
  }
  const usedPercent = pctFromTokens(usedTokens, budget);

  let pace;
  if (isRolling) {
    // No reset reference => cannot project pace honestly. Report level only.
    if (usedPercent != null && usedPercent >= 100) {
      pace = {
        verdict: PACE.EXHAUSTED,
        label: PACE_LABELS[PACE.EXHAUSTED],
        usedPercent,
        remainingPercent: 0,
        expectedPercent: 100,
        projectedPercent: usedPercent,
        elapsedFraction: 1,
        burnPerHour: null,
        msToReset: 0,
        etaExhaustMs: null,
        runsOutBeforeReset: true,
        confidence: 'low',
        explanation: 'Rolling 7-day usage already at or above the configured budget.',
      };
    } else {
      pace = {
        verdict: PACE.UNKNOWN,
        label: PACE_LABELS[PACE.UNKNOWN],
        usedPercent,
        remainingPercent: usedPercent != null ? Math.max(0, 100 - usedPercent) : null,
        expectedPercent: 100,
        projectedPercent: null,
        elapsedFraction: 1,
        burnPerHour: null,
        msToReset: 0,
        etaExhaustMs: null,
        runsOutBeforeReset: false,
        confidence: 'low',
        explanation:
          'Weekly reset time is unknown (Anthropic does not expose it). Set claude.weeklyResetAnchor in config.json for a weekly pace verdict; showing a rolling 7-day total instead.',
      };
    }
  } else {
    pace = computePace({ usedPercent, windowStartMs, windowEndMs, now, baseConfidence: 'low' });
  }

  return {
    key: 'weekly',
    label: 'Weekly',
    usedPercent,
    usedTokens,
    budgetTokens: budget ?? null,
    budgetEstimated: budget != null,
    messageCount,
    windowStartMs,
    windowEndMs,
    resetAtMs,
    isRolling,
    pace,
  };
}

/** Recursively list transcript files modified at/after `sinceMs`, newest first. */
function listTranscriptFiles(projectsDir, sinceMs) {
  if (!existsSync(projectsDir)) return [];
  /** @type {{path:string, mtimeMs:number}[]} */
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        try {
          const mtimeMs = statSync(full).mtimeMs;
          if (mtimeMs >= sinceMs) files.push({ path: full, mtimeMs });
        } catch {
          /* ignore */
        }
      }
    }
  };
  walk(projectsDir);
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files.map((f) => f.path);
}

/**
 * Build the Claude provider snapshot from transcript token usage.
 * @param {{ claudeProjectsDir: string, now: number, claudeConfig: any }} opts
 */
export function readClaudeSnapshot({ claudeProjectsDir, now, claudeConfig }) {
  const base = {
    provider: 'claude',
    displayName: 'Claude Code',
    ok: false,
    source: '',
    asOfMs: null,
    staleMs: null,
    plan: null,
    notes: [],
    windows: { fiveHour: null, weekly: null },
  };

  if (!existsSync(claudeProjectsDir)) {
    base.notes.push(`Claude transcripts directory not found at ${claudeProjectsDir}. Is Claude Code installed?`);
    return base;
  }

  // Read a little more than a week of files so the weekly window is fully covered.
  const sinceMs = now - WEEK_MS - 24 * 3600 * 1000;
  const files = listTranscriptFiles(claudeProjectsDir, sinceMs);
  if (files.length === 0) {
    base.notes.push('No recent Claude Code transcripts found (none modified in the last ~8 days).');
    base.source = claudeProjectsDir;
    return base;
  }

  /** @type {{id:string|null, timestampMs:number, tokens:number, model:string|null}[]} */
  let events = [];
  for (const file of files) {
    let content;
    try {
      content = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    events = events.concat(extractUsageEvents(content.split('\n')));
  }
  // The same message.id can appear across resumed/forked/compacted transcripts, so
  // dedupe again across files (extractUsageEvents only dedupes within a single file).
  events = dedupeEvents(events);

  if (events.length === 0) {
    base.notes.push('Found transcripts but no usage events to count.');
    base.source = claudeProjectsDir;
    return base;
  }

  const budget = claudeConfig || {};
  const anchorMs = budget.weeklyResetAnchor ? Date.parse(budget.weeklyResetAnchor) : null;

  base.ok = true;
  base.source = `${files.length} transcript file(s) under ${claudeProjectsDir}`;
  base.asOfMs = events.reduce((m, e) => Math.max(m, e.timestampMs), 0);
  base.staleMs = Math.max(0, now - base.asOfMs);
  base.windows.fiveHour = buildFiveHourWindow(events, { now, budget: budget.fiveHourTokenBudget ?? null });
  base.windows.weekly = buildWeeklyWindow(events, {
    now,
    budget: budget.weeklyTokenBudget ?? null,
    anchorMs,
  });

  // Explain the degraded states so the UI/README can surface them.
  if (!budget.fiveHourTokenBudget && !budget.weeklyTokenBudget) {
    base.notes.push(
      'Showing raw token usage. Claude Code does not store the real % limits, so set claude.fiveHourTokenBudget / weeklyTokenBudget in config.json to get a percentage and pace verdict.'
    );
  }
  if (!budget.weeklyResetAnchor) {
    base.notes.push('Weekly figure is a rolling 7-day total; set claude.weeklyResetAnchor for a fixed weekly window + verdict.');
  }
  return base;
}
