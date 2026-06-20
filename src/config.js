// @ts-check
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

/** Expand a leading ~ to the user's home directory. */
export function expandHome(p) {
  if (!p) return p;
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return p;
}

/**
 * Default configuration. Budgets are intentionally null: Anthropic does not publish
 * exact token caps, so we never invent a percentage. Set them in config.json to turn
 * Claude's token windows into a percentage + pace verdict.
 */
const DEFAULTS = {
  port: 4317,
  codexHome: '~/.codex',
  claudeProjectsDir: '~/.claude/projects',
  claude: {
    // Estimated token budget per rolling 5-hour block, or null to leave % unknown.
    fiveHourTokenBudget: null,
    // Estimated token budget per week, or null to leave % unknown.
    weeklyTokenBudget: null,
    // ISO timestamp of any known weekly reset moment. We step forward in 7-day
    // increments to find the current window. Null => weekly treated as rolling.
    weeklyResetAnchor: null,
  },
};

function deepMerge(base, override) {
  if (!override || typeof override !== 'object') return base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof out[k] === 'object') {
      out[k] = deepMerge(out[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Load config from (lowest -> highest priority): defaults, config.json, env vars.
 * @param {{cwd?: string}} [opts]
 */
export function loadConfig(opts = {}) {
  let cfg = structuredClone(DEFAULTS);

  const configPath = join(opts.cwd || repoRoot, 'config.json');
  if (existsSync(configPath)) {
    try {
      const fileCfg = JSON.parse(readFileSync(configPath, 'utf8'));
      cfg = deepMerge(cfg, fileCfg);
    } catch (err) {
      // A broken config file should not crash the app; surface and continue.
      console.warn(`[config] ignoring invalid config.json: ${err.message}`);
    }
  }

  // Environment overrides.
  if (process.env.USAGE_MONITOR_PORT) cfg.port = Number(process.env.USAGE_MONITOR_PORT);
  if (process.env.CODEX_HOME) cfg.codexHome = process.env.CODEX_HOME;
  if (process.env.CLAUDE_PROJECTS_DIR) cfg.claudeProjectsDir = process.env.CLAUDE_PROJECTS_DIR;

  // Resolve paths.
  cfg.codexHome = expandHome(cfg.codexHome);
  cfg.claudeProjectsDir = expandHome(cfg.claudeProjectsDir);
  cfg.repoRoot = repoRoot;
  return cfg;
}
