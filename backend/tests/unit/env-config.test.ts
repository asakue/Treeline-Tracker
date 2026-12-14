/**
 * @fileoverview Unit tests for backend environment validation (secure-by-default config).
 */

import { describe, it, expect } from 'vitest';
import {
  EnvValidationError,
  MIN_SECRET_LENGTH,
  loadBackendEnv,
  parseOrigins,
} from '../../src/config/env.js';

const STRONG_SECRET = 'a'.repeat(MIN_SECRET_LENGTH);

function productionEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://treeline:db-pass@postgres:5432/treeline_tracker',
    JWT_SECRET: STRONG_SECRET,
    JWT_REFRESH_SECRET: 'b'.repeat(MIN_SECRET_LENGTH),
    CORS_ORIGINS: 'https://app.treeline.example',
    ...overrides,
  };
}

describe('loadBackendEnv — production hardening', () => {
  it('accepts a complete production configuration', () => {
    const env = loadBackendEnv(productionEnv());

    expect(env.isProduction).toBe(true);
    expect(env.nodeEnv).toBe('production');
    expect(env.corsOrigins).toEqual(['https://app.treeline.example']);
    expect(env.corsWildcard).toBe(false);
    expect(env.databaseUrl).toContain('postgres:');
  });

  it('refuses to start without DATABASE_URL', () => {
    const source = productionEnv();
    delete source.DATABASE_URL;

    expect(() => loadBackendEnv(source)).toThrow(EnvValidationError);
    expect(() => loadBackendEnv(source)).toThrow(/DATABASE_URL/);
  });

  it('refuses to start without signing secrets', () => {
    const source = productionEnv();
    delete source.JWT_SECRET;
    delete source.JWT_REFRESH_SECRET;

    try {
      loadBackendEnv(source);
      throw new Error('expected validation failure');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as EnvValidationError).issues.join(' ')).toMatch(/JWT_SECRET/);
    }
  });

  it(`rejects secrets shorter than ${MIN_SECRET_LENGTH} characters`, () => {
    expect(() => loadBackendEnv(productionEnv({ JWT_SECRET: 'too-short' }))).toThrow(/JWT_SECRET/);
  });

  it('rejects a wildcard CORS allowlist when credentials are enabled', () => {
    expect(() => loadBackendEnv(productionEnv({ CORS_ORIGINS: '*' }))).toThrow(/CORS_ORIGINS/);
    expect(() =>
      loadBackendEnv(productionEnv({ CORS_ORIGINS: 'https://app.example,*' }))
    ).toThrow(/CORS_ORIGINS/);
  });

  it('requires an explicit CORS allowlist in production', () => {
    const source = productionEnv();
    delete source.CORS_ORIGINS;

    expect(() => loadBackendEnv(source)).toThrow(/CORS_ORIGINS/);
  });

  it('honours the legacy single-origin variable', () => {
    const source = productionEnv();
    delete source.CORS_ORIGINS;
    source.CORS_ORIGIN = 'https://legacy.example';

    expect(loadBackendEnv(source).corsOrigins).toEqual(['https://legacy.example']);
  });
});

describe('loadBackendEnv — development defaults', () => {
  it('never injects credentials into the development database URL', () => {
    const env = loadBackendEnv({ NODE_ENV: 'development' });

    expect(env.isProduction).toBe(false);
    expect(env.databaseUrl).toBe('postgres://localhost:5432/treeline_tracker');
    expect(env.databaseUrl).not.toContain('postgres:postgres');
    expect(env.corsOrigins).toEqual(['http://localhost:3000']);
  });

  it('keeps development defaults stable when only some variables are set', () => {
    const env = loadBackendEnv({ NODE_ENV: 'development', PORT: '4100' });
    expect(env.port).toBe(4100);
    expect(env.host).toBe('0.0.0.0');
  });
});

describe('parseOrigins', () => {
  it('splits, trims and normalizes origins', () => {
    const parsed = parseOrigins('https://a.example/ , http://localhost:3000,https://a.example');

    expect(parsed.origins).toEqual(['https://a.example', 'http://localhost:3000']);
    expect(parsed.wildcard).toBe(false);
  });

  it('detects an explicit wildcard', () => {
    expect(parseOrigins('*').wildcard).toBe(true);
    expect(parseOrigins('').wildcard).toBe(false);
    expect(parseOrigins(undefined)).toEqual({ origins: [], wildcard: false });
  });
});
