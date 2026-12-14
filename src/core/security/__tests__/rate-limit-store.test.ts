import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FileRateLimitStore,
  MemoryRateLimitStore,
  getRateLimitStore,
  resetRateLimitStore,
  type RateLimitStore,
} from '@/core/security/rate-limit-store';

let directory = '';

beforeEach(() => {
  resetRateLimitStore();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'treeline-rl-'));
});

afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

function runSuite(store: RateLimitStore, label: string) {
  describe(`${label} rate limit store`, () => {
    it('allows exactly `limit` attempts and then blocks with a retry hint', async () => {
      const now = 1_700_000_000_000;
      for (let i = 0; i < 3; i += 1) {
        const decision = await store.consume('ip:/api/auth/login', { limit: 3, windowMs: 60_000, now });
        expect(decision.allowed).toBe(true);
        expect(decision.remaining).toBe(2 - i);
      }

      const blocked = await store.consume('ip:/api/auth/login', { limit: 3, windowMs: 60_000, now });
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfter).toBeGreaterThan(0);
      expect(blocked.retryAfter).toBeLessThanOrEqual(60);
    });

    it('keeps separate counters per key', async () => {
      const now = 1_700_000_000_000;
      await store.consume('a', { limit: 1, windowMs: 60_000, now });
      const other = await store.consume('b', { limit: 1, windowMs: 60_000, now });
      expect(other.allowed).toBe(true);
    });

    it('opens a fresh window after the interval passes', async () => {
      const now = 1_700_000_000_000;
      await store.consume('k', { limit: 1, windowMs: 1_000, now });
      const blocked = await store.consume('k', { limit: 1, windowMs: 1_000, now });
      expect(blocked.allowed).toBe(false);

      const later = await store.consume('k', { limit: 1, windowMs: 1_000, now: now + 1_001 });
      expect(later.allowed).toBe(true);
    });

    it('counts concurrent attempts without losing increments', async () => {
      const now = 1_700_000_000_000;
      const results = await Promise.all(
        Array.from({ length: 10 }, () => store.consume('burst', { limit: 5, windowMs: 60_000, now }))
      );
      expect(results.filter((r) => r.allowed)).toHaveLength(5);
      expect(results.filter((r) => !r.allowed)).toHaveLength(5);
    });
  });
}

runSuite(new MemoryRateLimitStore(), 'memory');
runSuite(new FileRateLimitStore(path.join(os.tmpdir(), `treeline-rl-inline-${Date.now()}.json`)), 'file');

describe('FileRateLimitStore durability', () => {
  it('keeps counters across a restart (a new instance reads the same file)', async () => {
    const file = path.join(directory, 'rate-limits.json');
    const now = 1_700_000_000_000;

    const first = new FileRateLimitStore(file);
    await first.consume('ip:/api/auth/login', { limit: 2, windowMs: 60_000, now });
    await first.consume('ip:/api/auth/login', { limit: 2, windowMs: 60_000, now });

    // Simulates a redeploy: a brand-new store instance on the same volume.
    const second = new FileRateLimitStore(file);
    const decision = await second.consume('ip:/api/auth/login', { limit: 2, windowMs: 60_000, now });
    expect(decision.allowed).toBe(false);
  });

  it('starts empty when the document is corrupt instead of failing every request', async () => {
    const file = path.join(directory, 'rate-limits.json');
    fs.writeFileSync(file, '{ это не json', 'utf8');
    const decision = await new FileRateLimitStore(file).consume('k', { limit: 1, windowMs: 60_000 });
    expect(decision.allowed).toBe(true);
  });

  it('does not leave a temporary file behind', async () => {
    const file = path.join(directory, 'rate-limits.json');
    await new FileRateLimitStore(file).consume('k', { limit: 1, windowMs: 60_000 });
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
    expect(fs.existsSync(file)).toBe(true);
  });

  it('reset() clears the counters and the document', async () => {
    const file = path.join(directory, 'rate-limits.json');
    const store = new FileRateLimitStore(file);
    await store.consume('k', { limit: 1, windowMs: 60_000 });
    expect(fs.existsSync(file)).toBe(true);

    await store.reset();
    expect(fs.existsSync(file)).toBe(false);
    expect((await store.consume('k', { limit: 1, windowMs: 60_000 })).allowed).toBe(true);
  });
});

describe('getRateLimitStore', () => {
  it('uses memory when there is no data directory', () => {
    const store = getRateLimitStore({} as NodeJS.ProcessEnv);
    expect(store).toBeInstanceOf(MemoryRateLimitStore);
  });

  it('uses the durable file store when a data directory is configured', () => {
    const store = getRateLimitStore({ TREELINE_DATA_DIR: directory } as unknown as NodeJS.ProcessEnv);
    expect(store).toBeInstanceOf(FileRateLimitStore);
  });

  it('lets an operator force the backend explicitly', () => {
    expect(
      getRateLimitStore({ TREELINE_DATA_DIR: directory, RATE_LIMIT_BACKEND: 'memory' } as unknown as NodeJS.ProcessEnv)
    ).toBeInstanceOf(MemoryRateLimitStore);
    resetRateLimitStore();
    expect(
      getRateLimitStore({ RATE_LIMIT_BACKEND: 'file', TREELINE_DATA_DIR: directory } as unknown as NodeJS.ProcessEnv)
    ).toBeInstanceOf(FileRateLimitStore);
  });

  it('returns the same instance between calls (no per-request allocation)', () => {
    resetRateLimitStore();
    const a = getRateLimitStore({ TREELINE_DATA_DIR: directory } as unknown as NodeJS.ProcessEnv);
    const b = getRateLimitStore({ TREELINE_DATA_DIR: directory } as unknown as NodeJS.ProcessEnv);
    expect(a).toBe(b);
  });
});
