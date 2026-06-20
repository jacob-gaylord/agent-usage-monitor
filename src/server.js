// @ts-check
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { collectSnapshot } from './collect.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const publicDir = join(__dirname, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const config = loadConfig();

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(data);
}

async function serveStatic(res, urlPath) {
  // Resolve within publicDir only (prevent path traversal).
  const rel = normalize(urlPath === '/' ? '/index.html' : urlPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = join(publicDir, rel);
  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const content = await readFile(filePath);
    res.writeHead(200, {
      'content-type': MIME[extname(filePath)] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(content);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  try {
    if (url.pathname === '/api/usage') {
      sendJson(res, 200, collectSnapshot({ config }));
      return;
    }
    if (url.pathname === '/api/health') {
      sendJson(res, 200, { ok: true });
      return;
    }
    await serveStatic(res, url.pathname);
  } catch (err) {
    sendJson(res, 500, { error: String(err?.message || err) });
  }
});

const port = config.port;
server.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`\n  Agent Usage Monitor running:  http://localhost:${port}\n`);
  console.log(`  Codex sessions:    ${config.codexHome}/sessions`);
  console.log(`  Claude transcripts: ${config.claudeProjectsDir}`);
  const budgets = config.claude?.fiveHourTokenBudget || config.claude?.weeklyTokenBudget;
  if (!budgets) {
    console.log('\n  Tip: set Claude token budgets in config.json to enable % + pace for Claude.\n');
  } else {
    console.log('');
  }
});

export { server };
