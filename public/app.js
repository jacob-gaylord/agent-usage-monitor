/* Agent Usage Monitor — frontend. Plain DOM, no framework. */

const PROVIDER_GLYPH = { codex: '⌬', claude: '✳' };
const VERDICT_GLYPH = {
  ahead: '✓',
  on_pace: '→',
  at_risk: '!',
  runout: '⚠',
  exhausted: '⛔',
  unknown: '?',
};

const el = {
  cards: document.getElementById('cards'),
  updated: document.getElementById('updated'),
  meta: document.getElementById('meta'),
  refresh: document.getElementById('refresh'),
  auto: document.getElementById('auto'),
};

let lastSnapshot = null;
let autoTimer = null;

/* ---------- formatting helpers ---------- */
function fmtDuration(ms) {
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

function fmtAge(ms) {
  if (ms == null) return 'unknown';
  return fmtDuration(ms) + ' ago';
}

function fmtTokens(n) {
  if (n == null) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (abs >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (abs >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(n);
}

function fmtClock(ms) {
  if (ms == null) return '—';
  return new Date(ms).toLocaleString([], {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function pctStr(n) {
  if (n == null) return '—';
  return (Math.round(n * 10) / 10).toString();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* ---------- rendering ---------- */
function renderWindow(w) {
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

  if (knownPct) {
    const muted = w.expired ? ' muted' : '';
    figureHtml = `<span class="pct${muted}">${pctStr(w.usedPercent)}</span><span class="unit">%</span>`;
    barFill = Math.max(0, Math.min(100, w.usedPercent));
    barColorVerdict = w.expired ? 'unknown' : verdict;
    barLegendLeft = `${pctStr(w.usedPercent)}% used`;
    barLegendRight = expected != null && !w.expired ? `even pace ${pctStr(expected)}%` : '';
    if (expected != null && !w.expired) marker = `<div class="pace-marker" style="left:${expected}%"></div>`;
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

  // sub figure (token detail when we have a budget)
  let subfigure = '';
  if (knownPct && w.budgetTokens) {
    subfigure = `${fmtTokens(w.usedTokens)} / ${fmtTokens(w.budgetTokens)} tokens`;
  } else if (knownPct && w.usedTokens == null && w.remainingPercent != null) {
    subfigure = `${pctStr(pace.remainingPercent)}% remaining`;
  }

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

function renderProvider(p) {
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

function render(snapshot) {
  lastSnapshot = snapshot;
  el.cards.innerHTML = (snapshot.providers || []).map(renderProvider).join('');
  el.updated.textContent = 'updated ' + new Date(snapshot.generatedAtMs).toLocaleTimeString();
  if (snapshot.meta) {
    el.meta.textContent = `Codex: ${snapshot.meta.codexHome}  ·  Claude: ${snapshot.meta.claudeProjectsDir}`;
  }
}

/* live countdowns / ages tick without a full refetch */
function tick() {
  document.querySelectorAll('[data-reset]').forEach((node) => {
    const ts = Number(node.getAttribute('data-reset'));
    if (ts) node.textContent = `resets in ${fmtDuration(ts - Date.now())}`;
  });
  document.querySelectorAll('[data-age]').forEach((node) => {
    const ts = Number(node.getAttribute('data-age'));
    if (ts) node.textContent = `as of ${fmtAge(Date.now() - ts)}`;
  });
}

async function refresh() {
  try {
    const res = await fetch('/api/usage', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    render(await res.json());
  } catch (err) {
    el.cards.innerHTML = `<div class="loading">Could not load usage: ${escapeHtml(String(err.message || err))}</div>`;
  }
}

function setupAuto() {
  if (autoTimer) clearInterval(autoTimer);
  if (el.auto.checked) autoTimer = setInterval(refresh, 30000);
}

el.refresh.addEventListener('click', refresh);
el.auto.addEventListener('change', setupAuto);
setInterval(tick, 1000);
setupAuto();
refresh();
