import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

describe('Architectural Integrity Gate (deslop-please)', () => {
  it('passes official deslop-please with zero diagnostics across workspace packages and root src/', () => {
    const scriptPath = path.resolve(process.cwd(), 'scripts', 'deslop-check.mjs');
    const stdout = execFileSync(process.execPath, [scriptPath, '--json'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });

    const report = JSON.parse(stdout);
    expect(report.ok).toBe(true);
    expect(report.totalCount).toBe(0);
    expect(report.workspace?.count).toBe(0);
    expect(report.root?.count).toBe(0);
  });
});
