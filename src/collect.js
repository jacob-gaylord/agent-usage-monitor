// @ts-check
import { loadConfig } from './config.js';
import { readCodexSnapshot } from './codex.js';
import { readClaudeSnapshot } from './claude.js';

/**
 * Gather a full dashboard snapshot for both providers. Each provider is isolated in a
 * try/catch so one broken/missing source degrades to an error card instead of taking
 * down the whole dashboard.
 *
 * @param {{ now?: number, config?: any }} [opts]
 */
export function collectSnapshot(opts = {}) {
  const config = opts.config || loadConfig();
  const now = opts.now ?? Date.now();

  const providers = [];

  providers.push(safe('codex', () => readCodexSnapshot({ codexHome: config.codexHome, now })));
  providers.push(
    safe('claude', () =>
      readClaudeSnapshot({
        claudeProjectsDir: config.claudeProjectsDir,
        now,
        claudeConfig: config.claude,
      })
    )
  );

  return {
    generatedAtMs: now,
    providers,
    meta: {
      codexHome: config.codexHome,
      claudeProjectsDir: config.claudeProjectsDir,
      claudeBudgetsConfigured: Boolean(
        config.claude?.fiveHourTokenBudget || config.claude?.weeklyTokenBudget
      ),
    },
  };
}

function safe(provider, fn) {
  try {
    return fn();
  } catch (err) {
    return {
      provider,
      displayName: provider === 'codex' ? 'Codex' : 'Claude Code',
      ok: false,
      source: '',
      asOfMs: null,
      staleMs: null,
      plan: null,
      notes: [`Failed to read ${provider} usage: ${err?.message || err}`],
      windows: { fiveHour: null, weekly: null },
    };
  }
}
