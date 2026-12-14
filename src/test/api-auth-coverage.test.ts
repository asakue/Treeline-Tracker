import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Architecture guard: every data-carrying API route must go through the verified-session
 * authenticator. This test fails when a new route is added without an auth check, which is
 * exactly how the previous header-trust bypass could reappear unnoticed.
 */

const API_ROOT = path.resolve(process.cwd(), 'src', 'app', 'api');

/**
 * Routes that legitimately need no identity:
 * - `/api/auth/**` — they establish the session itself (and are rate limited + CSRF guarded)
 * - pure computation endpoints with no stored data and no personal records
 */
const PUBLIC_BY_DESIGN: Array<{ match: RegExp; reason: string }> = [
  { match: /^auth[\\/].*route\.ts$/, reason: 'session establishment endpoints' },
  {
    match: /^routes[\\/]classify[\\/]route\.ts$/,
    reason: 'pure terrain classification, no persistence or personal data',
  },
  {
    match: /^navigation[\\/]evaluate[\\/]route\.ts$/,
    reason: 'pure navigation evaluation, no persistence or personal data',
  },
  {
    match: /^health[\\/]route\.ts$/,
    reason: 'liveness probe: exposes only boolean capability flags and the build version',
  },
];

function collectRouteFiles(directory: string): string[] {
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectRouteFiles(fullPath));
    } else if (entry.name === 'route.ts') {
      files.push(fullPath);
    }
  }
  return files;
}

describe('API authentication coverage', () => {
  const routeFiles = collectRouteFiles(API_ROOT);

  it('finds the API route surface', () => {
    expect(routeFiles.length).toBeGreaterThan(8);
  });

  it('requires a verified session on every data route', () => {
    const unguarded = routeFiles
      .map((file) => ({
        relative: path.relative(API_ROOT, file),
        source: fs.readFileSync(file, 'utf8'),
      }))
      .filter(({ relative }) => !PUBLIC_BY_DESIGN.some((rule) => rule.match.test(relative)))
      .filter(
        ({ source }) =>
          !source.includes('authenticateRequest') && !source.includes('requireUser')
      )
      .map(({ relative }) => relative);

    expect(
      unguarded,
      `Маршруты без проверки сессии: ${unguarded.join(', ')}. Добавьте authenticateRequest().`
    ).toEqual([]);
  });

  it('never trusts identity headers or unsigned base64 tokens', () => {
    const offenders: string[] = [];

    const scan = (directory: string): void => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          scan(fullPath);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.(ts|tsx)$/.test(entry.name)) continue;

        // Scan executable code only: documentation may legitimately name the removed headers.
        const source = fs
          .readFileSync(fullPath, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, ' ')
          .replace(/^[ \t]*\/\/.*$/gm, ' ');
        if (/x-user-role|x-user-id/.test(source)) offenders.push(`${fullPath}: identity headers`);
        if (/Buffer\.from\(token/.test(source)) {
          offenders.push(`${fullPath}: base64 token decoding`);
        }
      }
    };

    scan(path.resolve(process.cwd(), 'src'));

    expect(offenders, `Найдены доверенные identity-заголовки: ${offenders.join(', ')}`).toEqual([]);
  });
});
