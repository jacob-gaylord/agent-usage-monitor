/* Agent Usage Monitor — pure presentation helpers.
 * No DOM access here, so this module is unit-testable under node:test. app.js imports
 * these and wires them to the DOM. */

export const PROVIDER_GLYPH = { codex: '⌬', claude: '✳' };
export const VERDICT_GLYPH = {
  ahead: '✓',
  on_pace: '→',
  at_risk: '!',
  runout: '⚠',
  exhausted: '⛔',
  unknown: '?',
};

/* ---------- formatting helpers ---------- */
export function fmtDuration(ms) {
  if (ms == null || !isFinite(ms)) return '—';
  if (ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

export function fmtAge(ms) {
  if (ms == null) return 'unknown';
  return fmtDuration(ms) + ' ago';
}

export function fmtTokens(n) {
  if (n == null) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (abs >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (abs >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(n);
}

export function fmtClock(ms) {
  if (ms == null) return '—';
  return new Date(ms).toLocaleString([], {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function pctStr(n) {
  if (n == null) return '—';
  return (Math.round(n * 10) / 10).toString();
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/**
 * Build the secondary line shown under the big figure.
 *
 * For any window where the percentage is KNOWN, we always surface remaining % so a
 * budgeted window shows both used % (the big figure) and remaining % at a glance. The
 * remaining value comes from the pace data (`w.pace.remainingPercent`), with a safe
 * fallback of 100 − usedPercent. When a token budget is configured (Claude) we append
 * the used/budget token detail. Windows with an unknown % already show their token total
 * in the main figure, so there's nothing to add; an expired/stale window's live remaining
 * is unknown, so we don't imply one.
 */
export function windowSubfigure(w) {
  if (!w || w.usedPercent == null) return '';
  if (w.expired) {
    // Window has reset since the reading; remaining is not a live value.
    return w.budgetTokens ? `${fmtTokens(w.usedTokens)} / ${fmtTokens(w.budgetTokens)} tokens (last known)` : '';
  }
  if (w.inactive) {
    // No active block: the full budget is available, but there's no live window to be
    // "remaining" within, so don't phrase it as a live remaining %.
    return w.budgetTokens ? `${fmtTokens(w.usedTokens)} / ${fmtTokens(w.budgetTokens)} tokens available` : '';
  }
  const pace = w.pace || {};
  const remaining = pace.remainingPercent != null ? pace.remainingPercent : Math.max(0, 100 - w.usedPercent);
  const parts = [`${pctStr(remaining)}% remaining`];
  if (w.budgetTokens) parts.push(`${fmtTokens(w.usedTokens)} / ${fmtTokens(w.budgetTokens)} tokens`);
  return parts.join(' · ');
}

/* ---------- card rendering (returns HTML strings) ---------- */
export function renderWindow(w) {
  if (!w) {
    return `<div class="window"><div class="window-label">—</div><div class="subfigure">No data</div></div>`;
  }
  const pace = w.pace || {};
  const verdict = pace.verdict || 'unknown';
  const knownPct = w.usedPercent != null;
  const expected = pace.expectedPercent != null ? Math.max(0, Math.min(100, pace.expectedPercent)) : null;
  const elapsedPct = pace.elapsedFraction != null ? Math.round(pace.elapsedFraction * 100) : null;

  // reset / window status text
  let resetText;
  if (w.expired) resetText = 'window elapsed (stale)';
  else if (w.inactive) resetText = 'no active block';
  else if (w.isRolling) resetText = 'rolling 7-day';
  else if (w.resetAtMs) resetText = `resets in ${fmtDuration(w.resetAtMs - Date.now())}`;
  else resetText = '—';

  // main figure
  let figureHtml;
  let barFill;
  let barColorVerdict;
  let barLegendLeft;
  let barLegendRight;
  let marker = '';

  // Expired (stale) and inactive (no active block) windows both lack a live pacing
  // context, so they're dimmed and show no even-pace marker.
  const dim = w.expired || w.inactive;
  if (knownPct) {
    const muted = dim ? ' muted' : '';
    figureHtml = `<span class="pct${muted}">${pctStr(w.usedPercent)}</span><span class="unit">%</span>`;
    barFill = Math.max(0, Math.min(100, w.usedPercent));
    barColorVerdict = dim ? 'unknown' : verdict;
    barLegendLeft = `${pctStr(w.usedPercent)}% used`;
    barLegendRight = expected != null && !dim ? `even pace ${pctStr(expected)}%` : '';
    if (expected != null && !dim) marker = `<div class="pace-marker" style="left:${expected}%"></div>`;
  } else if (w.usedTokens != null) {
    figureHtml = `<span class="pct muted">${fmtTokens(w.usedTokens)}</span><span class="unit">tokens</span>`;
    barFill = elapsedPct != null ? elapsedPct : 0;
    barColorVerdict = 'unknown';
    barLegendLeft = `${w.messageCount ?? 0} msgs`;
    barLegendRight = elapsedPct != null && !w.isRolling ? `${elapsedPct}% of window elapsed` : '';
  } else {
    figureHtml = `<span class="pct muted">—</span>`;
    barFill = 0;
    barColorVerdict = 'unknown';
    barLegendLeft = '';
    barLegendRight = '';
  }

  const subfigure = windowSubfigure(w);

  // trend block
  const trend = [];
  if (pace.burnPerHour != null) {
    const unit = knownPct ? '%/h' : '';
    trend.push(`<span class="k">burn</span> <b>${pace.burnPerHour}${unit}</b>`);
  }
  if (pace.projectedPercent != null && !w.expired) {
    trend.push(`<span class="k">projected</span> <b>${pctStr(pace.projectedPercent)}%</b> by reset`);
  }
  if (pace.runsOutBeforeReset && pace.etaExhaustMs) {
    trend.push(`<span class="k">hits 100%</span> <b>${fmtClock(pace.etaExhaustMs)}</b>`);
  }
  if (!w.isRolling && w.resetAtMs && !w.expired) {
    trend.push(`<span class="k">reset</span> <b>${fmtClock(w.resetAtMs)}</b>`);
  }

  return `
    <div class="window">
      <div class="window-head">
        <span class="window-label">${escapeHtml(w.label)}</span>
        <span class="reset" data-reset="${w.resetAtMs && !w.expired && !w.isRolling ? w.resetAtMs : ''}">${escapeHtml(resetText)}</span>
      </div>
      <div class="figure">${figureHtml}</div>
      <div class="subfigure">${escapeHtml(subfigure)}</div>
      <div class="bar">
        <div class="bar-fill ${barColorVerdict}" style="width:${barFill}%; background:var(--${barColorVerdict})"></div>
        ${marker}
      </div>
      <div class="bar-legend"><span>${escapeHtml(barLegendLeft)}</span><span>${escapeHtml(barLegendRight)}</span></div>
      <div class="verdict ${verdict}"><span class="dot ${verdict}"></span>${VERDICT_GLYPH[verdict] || ''} ${escapeHtml(pace.label || 'Unknown')}</div>
      <div class="trend">${trend.join(' &nbsp;·&nbsp; ')}</div>
    </div>`;
}

export function renderProvider(p) {
  const glyph = PROVIDER_GLYPH[p.provider] || '•';
  const badges = [];
  if (p.plan) badges.push(`<span class="badge">${escapeHtml(p.plan)}</span>`);
  if (!p.ok) badges.push(`<span class="badge err">unavailable</span>`);
  else if (p.asOfMs) {
    const stale = p.staleMs != null && p.staleMs > 6 * 3600 * 1000;
    badges.push(`<span class="badge ${stale ? 'stale' : ''}" data-age="${p.asOfMs}">as of ${fmtAge(Date.now() - p.asOfMs)}</span>`);
  }

  const notes = (p.notes || []).map((n) => `<div class="note">${escapeHtml(n)}</div>`).join('');

  let body;
  if (!p.ok) {
    body = `<div class="windows"><div>${notes || 'No data available.'}</div></div>`;
    return `<section class="card errcard">
      <div class="card-head"><div class="name"><span class="glyph">${glyph}</span>${escapeHtml(p.displayName)}</div><div class="badges">${badges.join('')}</div></div>
      ${body}
    </section>`;
  }

  body = `<div class="windows">${renderWindow(p.windows.fiveHour)}${renderWindow(p.windows.weekly)}</div>`;
  return `<section class="card">
    <div class="card-head"><div class="name"><span class="glyph">${glyph}</span>${escapeHtml(p.displayName)}</div><div class="badges">${badges.join('')}</div></div>
    ${body}
    ${notes ? `<div class="notes">${notes}</div>` : ''}
  </section>`;
}
