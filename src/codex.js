// @ts-check
import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { computePace, PACE, PACE_LABELS } from './pacing.js';

/**
 * Codex CLI writes "session rollout" JSONL files under ~/.codex/sessions/YYYY/MM/DD/.
 * Each `token_count` event carries a `rate_limits` object with the live limits the
 * `/status` command shows:
 *   rate_limits.primary   -> short window (window_minutes 300 = 5 hours)
 *   rate_limits.secondary -> long window  (window_minutes 10080 = 7 days = weekly)
 * Each has `used_percent` and `resets_at` (unix seconds). This is authoritative data
 * straight from the API, not an estimate.
 */

const WINDOW_FIVE_HOUR_MIN = 300;
const WINDOW_WEEKLY_MIN = 10080;

/**
 * Find the freshest rate_limits reading from a set of JSONL lines. Pure: no I/O.
 * @param {string[]} lines  raw JSONL strings (non-matching lines are ignored)
 * @returns {{ timestampMs: number, rateLimits: any, plan: string|null }|null}
 */
export function extractLatestRateLimits(lines) {
  let best = null;
  for (const line of lines) {
    // Cheap pre-filter before JSON.parse.
    if (!line || line.indexOf('rate_limits') === -1) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const payload = obj?.payload ?? obj;
    const rl = payload?.rate_limits;
    if (!rl || (!rl.primary && !rl.secondary)) continue;
    const ts = Date.parse(obj?.timestamp ?? payload?.timestamp ?? '');
    const timestampMs = Number.isNaN(ts) ? 0 : ts;
    if (!best || timestampMs >= best.timestampMs) {
      best = { timestampMs, rateLimits: rl, plan: rl.plan_type ?? null };
    }
  }
  return best;
}

/**
 * Turn one Codex rate-limit window into a normalized window snapshot.
 * @param {'fiveHour'|'weekly'} key
 * @param {any} win  { used_percent, window_minutes, resets_at }
 * @param {number} now
 */
export function toWindow(key, win, now) {
  if (!win) return null;
  const label = key === 'fiveHour' ? '5-hour' : 'Weekly';
  const windowMinutes = win.window_minutes ?? (key === 'fiveHour' ? WINDOW_FIVE_HOUR_MIN : WINDOW_WEEKLY_MIN);
  const resetAtMs = typeof win.resets_at === 'number' ? win.resets_at * 1000 : null;
  const windowEndMs = resetAtMs ?? now;
  const windowStartMs = windowEndMs - windowMinutes * 60 * 1000;
  const usedPercent = typeof win.used_percent === 'number' ? win.used_percent : null;

  // If the reading is old enough that its reset time has passed, the window has since
  // reset and the live usage is unknown. Show the last-known % but don't fake a verdict.
  const expired = resetAtMs != null && resetAtMs <= now;
  const pace = expired
    ? {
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
          'This window has already reset since the last reading, so the live value is unknown. Run Codex to refresh.',
      }
    : computePace({ usedPercent, windowStartMs, windowEndMs, now });

  return {
    key,
    label,
    usedPercent,
    usedTokens: null,
    budgetTokens: null,
    budgetEstimated: false,
    expired,
    windowStartMs,
    windowEndMs,
    resetAtMs,
    pace,
  };
}

/** List session JSONL files, newest first, optionally limited. */
function listSessionFiles(sessionsDir, limit = 12) {
  if (!existsSync(sessionsDir)) return [];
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
          files.push({ path: full, mtimeMs: statSync(full).mtimeMs });
        } catch {
          /* ignore unreadable */
        }
      }
    }
  };
  walk(sessionsDir);
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files.slice(0, limit).map((f) => f.path);
}

/**
 * Build the Codex provider snapshot by reading the most recent session files.
 * @param {{ codexHome: string, now: number }} opts
 */
export function readCodexSnapshot({ codexHome, now }) {
  const base = {
    provider: 'codex',
    displayName: 'Codex',
    ok: false,
    source: '',
    asOfMs: null,
    staleMs: null,
    plan: null,
    notes: [],
    windows: { fiveHour: null, weekly: null },
  };

  const sessionsDir = join(codexHome, 'sessions');
  if (!existsSync(sessionsDir)) {
    base.notes.push(`Codex sessions directory not found at ${sessionsDir}. Is the Codex CLI installed and signed in?`);
    return base;
  }

  const files = listSessionFiles(sessionsDir);
  if (files.length === 0) {
    base.notes.push('No Codex session files found yet. Start a Codex session to populate usage data.');
    base.source = sessionsDir;
    return base;
  }

  // Scan newest files until we find a rate_limits reading.
  let latest = null;
  let usedFile = null;
  for (const file of files) {
    let content;
    try {
      content = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const found = extractLatestRateLimits(content.split('\n'));
    if (found && (!latest || found.timestampMs >= latest.timestampMs)) {
      latest = found;
      usedFile = file;
    }
    // The newest file usually holds the freshest reading; stop once we have one.
    if (latest) break;
  }

  if (!latest) {
    base.notes.push('Found Codex sessions but none contained a rate-limit reading. Run /status inside Codex to refresh it.');
    base.source = sessionsDir;
    return base;
  }

  base.ok = true;
  base.source = usedFile;
  base.asOfMs = latest.timestampMs || null;
  base.staleMs = base.asOfMs ? Math.max(0, now - base.asOfMs) : null;
  base.plan = latest.plan;
  base.windows.fiveHour = toWindow('fiveHour', latest.rateLimits.primary, now);
  base.windows.weekly = toWindow('weekly', latest.rateLimits.secondary, now);

  if (base.staleMs && base.staleMs > 6 * 3600 * 1000) {
    base.notes.push('Reading is from a past session; figures update when you next run Codex. Treat as last-known.');
  }
  return base;
}
