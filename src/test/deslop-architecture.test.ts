import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

describe('Architectural Integrity Gate (deslop-please)', () => {
  it('passes official deslop-please with zero diagnostics across workspace packages and root src/', () => {
    const scriptPath = path.resolve(process.cwd(), 'scripts', 'deslop-check.mjs');
    // The checker walks the whole tree; under a parallel test run it needs room to breathe and
    // must not fail spuriously on an arbitrary default timeout.
    const runChecker = () =>
      execFileSync(process.execPath, [scriptPath, '--json'], {
        cwd: process.cwd(),
        encoding: 'utf8',
        timeout: 180_000,
        maxBuffer: 16 * 1024 * 1024,
      });

    let stdout: string;
    try {
      stdout = runChecker();
    } catch {
      stdout = runChecker();
    }

    const report = JSON.parse(stdout);
    expect(report.ok).toBe(true);
    expect(report.totalCount).toBe(0);
    expect(report.workspace?.count).toBe(0);
    expect(report.root?.count).toBe(0);
    // The Vitest default (5 s) is shorter than a cold run of the checker on a busy machine.
  }, 180_000);
});
