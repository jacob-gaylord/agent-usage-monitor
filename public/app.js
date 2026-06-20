/* Agent Usage Monitor — frontend DOM wiring. Pure rendering lives in render.js. */
import { renderProvider, fmtDuration, fmtAge, escapeHtml } from './render.js';

const el = {
  cards: document.getElementById('cards'),
  updated: document.getElementById('updated'),
  meta: document.getElementById('meta'),
  refresh: document.getElementById('refresh'),
  auto: document.getElementById('auto'),
};

let autoTimer = null;

function render(snapshot) {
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
