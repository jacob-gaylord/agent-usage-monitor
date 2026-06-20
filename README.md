# Agent Usage Monitor

A small, polished local dashboard that shows your **Codex** and **Claude Code** usage at a
glance — 5-hour and weekly windows, remaining percentage, reset countdowns, and a
plain-English **pace verdict** (*on pace / ahead of pace / at risk / likely to run out before
reset*).

It reads from the data the CLIs already write to disk — no API keys, no telemetry, no demo
data. If a source is unavailable, the matching card degrades gracefully and tells you exactly
what it could not read.

```
┌─ Codex ──────────────── Pro · as of 2d ago ─┐  ┌─ Claude Code ──────────── as of 4s ago ─┐
│ 5-HOUR        WEEKLY                          │  │ 5-HOUR             WEEKLY                │
│ 12%           2%                              │  │ 14.7%              54.7%                 │
│ ▓▓░░░░░░░░░   ▓░░░░░┊░░░░  ← even-pace mark   │  │ ▓▓░┊░░░░░░  44M/300M  ▓▓▓▓▓┊░  1.1B/2B   │
│ Pace unknown  ✓ Ahead of pace                │  │ ! At risk          ! At risk            │
└──────────────────────────────────────────────┘  └─────────────────────────────────────────┘
```

Zero runtime dependencies — just Node.js (>=20) and the standard library.

## Quick start

```bash
npm start          # serves http://localhost:4317
```

Open the URL. That's it — no `npm install` needed (there are no dependencies). The dashboard
auto-refreshes every 30s; countdowns tick live.

Other commands:

```bash
npm run snapshot   # print the raw JSON snapshot to stdout (debugging / piping)
npm test           # unit tests for the pacing + parsing logic (node --test)
npm run check      # static syntax gate across all source (node --check)
npm run verify     # check + test together
```

## How it gets the data

| Provider | Source | What we get |
| --- | --- | --- |
| **Codex** | `~/.codex/sessions/**/*.jsonl` rollout files | **Authoritative.** Each `token_count` event carries a `rate_limits` object (the same numbers Codex `/status` shows): `primary` = 5-hour window, `secondary` = weekly, each with `used_percent` and `resets_at`. We read the freshest event. |
| **Claude Code** | `~/.claude/projects/**/*.jsonl` transcripts | **Reconstructed.** Claude Code does **not** persist the real % limits (those come from API headers and aren't written to disk). It *does* record per-message token usage, so we sum tokens over a 5-hour activity block and a rolling 7-day window (the approach `ccusage` popularized). |

Because Claude's real limits aren't on disk, its percentage/verdict are only produced when you
supply token **budgets** (see Configuration). Without budgets it still shows raw token usage
and message counts; the 5-hour timing is only shown when there is an active block.

### Graceful degradation

- **Codex not installed / no sessions** → card explains the directory wasn't found.
- **Codex reading is old** → the 5-hour window's reset has passed, so we show the last-known
  value muted, label it *window elapsed (stale)*, and mark the verdict unknown rather than
  faking a live number. A "as of N ago" badge shows the reading's age.
- **Claude budgets not set** → shows tokens + message counts; verdict is *Pace unknown* with a
  note telling you which config keys unlock the percentage.
- **Any source throws** → that provider becomes a single error card; the other still renders.

## Configuration

Everything works with defaults. To customize, copy `config.example.json` → `config.json`
(gitignored) and set any of:

```jsonc
{
  "port": 4317,
  "codexHome": "~/.codex",
  "claudeProjectsDir": "~/.claude/projects",
  "claude": {
    // Claude Code does not expose its real token caps, so set estimates to turn
    // Claude's token windows into a percentage + pace verdict. Tokens counted =
    // input + output + cache. Pick numbers that match how you hit your plan's limits.
    "fiveHourTokenBudget": 300000000,
    "weeklyTokenBudget": 2000000000,
    // ISO timestamp of any one known weekly reset. The app steps forward in 7-day
    // increments to find the current window. Omit for a rolling 7-day total.
    "weeklyResetAnchor": "2026-06-15T09:00:00Z"
  }
}
```

Env overrides: `USAGE_MONITOR_PORT`, `CODEX_HOME`, `CLAUDE_PROJECTS_DIR`.

> Codex needs no configuration — its percentages are read directly from session data.

## How the pace verdict is computed

A usage limit is a budget meant to last the **whole window**. If you spend it evenly you hit
**100% exactly at reset** — the *even-pace line*. The engine ([`src/pacing.js`](src/pacing.js))
compares your actual usage to that line and **projects** where you'll end up at the current
burn rate:

```
elapsedFraction = (now − windowStart) / (windowEnd − windowStart)
expectedPercent = elapsedFraction × 100          // the even-pace line
projectedPercent = usedPercent / elapsedFraction // where you'll land at reset
burnPerHour     = usedPercent / hoursElapsed
```

Verdict bands on `projectedPercent`:

| Projected at reset | Verdict |
| --- | --- |
| ≤ 85% | **Ahead of pace** (comfortable headroom) |
| 86–102% | **On pace** (using ~the full budget) |
| 103–135% | **At risk** (trending over — ease off) |
| > 135% | **Likely to run out before reset** |
| used ≥ 100% | **Limit reached** |
| no % available | **Pace unknown** |

Confidence is flagged **low** when the window is <10% elapsed (projections are noisy early) or
when the percentage comes from an estimated budget. The dashed marker on each bar is the
even-pace line for the time elapsed, so you can *see* whether your fill is ahead of or behind
schedule.

## Limitations

- **Claude percentages are estimates.** Anthropic doesn't publish exact token caps or expose
  the live % on disk, so Claude's % depends on the budgets you configure. Token counts are
  exact, and the 5-hour reset is exact for an active block; the % is a calibrated proxy.
- **Claude weekly reset** isn't recorded anywhere readable. Without `weeklyResetAnchor` it's
  shown as a rolling 7-day total (no countdown, no projected verdict).
- **Codex figures are last-known.** They refresh whenever Codex writes a new `token_count`
  event (i.e. when you use Codex). Between sessions the dashboard shows the most recent reading
  and its age.
- Token counting for Claude includes cache-read tokens, which inflate raw totals; that's fine
  as long as your budget is calibrated in the same unit (the app always counts the same way).

## Project layout

```
src/
  pacing.js    pure pace engine (verdict bands, projection, burn, ETA) — tested
  codex.js     parse Codex session rate-limit events                    — tested
  claude.js    reconstruct Claude usage from transcript tokens          — tested
  collect.js   orchestrate both providers with per-provider isolation
  config.js    defaults + config.json + env overrides
  server.js    zero-dep node:http server: /api/usage + static files
  cli.js       `npm run snapshot` — JSON to stdout
public/        index.html, styles.css, app.js (no framework)
test/          node:test unit tests for pacing + both parsers
```

## Tests

`npm test` runs the unit suite covering the pacing bands/projection/ETA, the Codex rate-limit
extraction (including stale/expired handling), the Claude token-window logic (block detection,
duplicate-record dedup, budget vs. no-budget, rolling vs. anchored weekly, idle/no-active
block), and the dashboard renderer (used % + remaining %). `npm run check` parses every source
file. `npm run verify` runs both.
