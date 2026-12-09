#!/usr/bin/env node
/**
 * Dual-mode architectural lint runner using the official `deslop-please` binary.
 *
 * 1. Workspace mode: checks `backend/` and `packages/lora-mesh/`.
 * 2. Isolated root mode: copies `src/`, `tsconfig.json`, and `package.json` (without `workspaces`)
 *    into a temporary directory so `deslop-please` also analyzes the root Next.js application.
 *
 * Usage:
 *   node scripts/deslop-check.mjs
 *   node scripts/deslop-check.mjs --json
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT_DIR = process.cwd();
const OUTPUT_JSON = process.argv.includes('--json');

function resolveDeslopBinary() {
  const candidates = [
    process.env.DESLOP_PLEASE_BIN,
    '/usr/local/bin/deslop-please',
    path.join(os.homedir(), '.local', 'bin', 'deslop-please'),
    'deslop-please',
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // try next candidate
    }
  }

  return null;
}

function runDeslopJson(binary, cwd) {
  try {
    const stdout = execFileSync(binary, ['--json'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(stdout);
  } catch (err) {
    const stdout = err?.stdout ? String(err.stdout) : '';
    if (stdout.trim().startsWith('{')) {
      return JSON.parse(stdout);
    }
    throw new Error(`deslop-please failed in ${cwd}: ${err?.stderr || err?.message || err}`);
  }
}

function runIsolatedRootScan(binary) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'treeline-deslop-root-'));
  try {
    const pkgPath = path.join(ROOT_DIR, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    delete pkg.workspaces;

    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify(pkg, null, 2));
    fs.copyFileSync(path.join(ROOT_DIR, 'tsconfig.json'), path.join(tmpDir, 'tsconfig.json'));
    fs.cpSync(path.join(ROOT_DIR, 'src'), path.join(tmpDir, 'src'), { recursive: true });

    const allowFile = path.join(ROOT_DIR, '.deslop-please.allow');
    if (fs.existsSync(allowFile)) {
      fs.copyFileSync(allowFile, path.join(tmpDir, '.deslop-please.allow'));
    }

    return runDeslopJson(binary, tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function formatDiagnostics(label, result) {
  if (result.ok && result.count === 0) {
    console.log(`[deslop] ${label}: OK (0 issues)`);
    return;
  }

  console.error(`[deslop] ${label}: FAILED (${result.count} issue(s))`);
  for (const diag of result.diagnostics || []) {
    const loc = diag.file ? ` (${diag.file}${diag.line ? `:${diag.line}` : ''})` : '';
    console.error(`  - [${diag.lint}] ${diag.key}${loc}: ${diag.message}`);
    for (const note of diag.notes || []) {
      console.error(`      ${note}`);
    }
  }
}

const binary = resolveDeslopBinary();
if (!binary) {
  const message =
    'Official `deslop-please` binary not found. Install it from https://github.com/deterministic-machines/deslop-please (e.g. curl -fsSL https://raw.githubusercontent.com/deterministic-machines/deslop-please/main/install.sh | sh).';
  if (OUTPUT_JSON) {
    console.error(JSON.stringify({ ok: false, error: message }));
  } else {
    console.error(`[deslop] ${message}`);
  }
  process.exit(1);
}

const workspaceResult = runDeslopJson(binary, ROOT_DIR);
const rootResult = runIsolatedRootScan(binary);

const combined = {
  ok: Boolean(workspaceResult.ok && rootResult.ok && workspaceResult.count === 0 && rootResult.count === 0),
  totalCount: (workspaceResult.count || 0) + (rootResult.count || 0),
  workspace: workspaceResult,
  root: rootResult,
};

if (OUTPUT_JSON) {
  console.log(JSON.stringify(combined, null, 2));
} else {
  formatDiagnostics('workspace (backend/ + packages/lora-mesh/)', workspaceResult);
  formatDiagnostics('root app (src/)', rootResult);
}

process.exit(combined.ok ? 0 : 1);
