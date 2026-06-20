#!/usr/bin/env node
// Lightweight, zero-dependency static gate: parse every source file with
// `node --check`. Catches syntax errors across src/, test/, public/, scripts/.
import { readdirSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['src', 'public', 'scripts', 'test'];

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (e.isFile() && (extname(full) === '.js' || extname(full) === '.mjs')) out.push(full);
  }
}

const files = [];
for (const d of DIRS) {
  const abs = join(root, d);
  try {
    statSync(abs);
  } catch {
    continue;
  }
  walk(abs, files);
}

let failed = 0;
for (const file of files.sort()) {
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  const rel = file.slice(root.length + 1);
  if (r.status === 0) {
    console.log(`  ok   ${rel}`);
  } else {
    failed++;
    console.error(`  FAIL ${rel}\n${r.stderr}`);
  }
}

console.log(`\nchecked ${files.length} file(s), ${failed} failure(s)`);
process.exit(failed === 0 ? 0 : 1);
