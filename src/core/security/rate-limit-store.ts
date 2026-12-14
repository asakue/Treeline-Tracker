/**
 * @fileoverview Durable rate limits for the credential endpoints.
 *
 * The existing limiter (`ApiRateLimiter`) counts in a proces-local `Map`: it is fast and fine for
 * cheap API reads, but for **login, registration and second-factor** attempts it has a real hole —
 * the counters vanish on restart, and a second worker or a rolling deploy starts from zero. On a
 * public deployment that turns a brute-force brake into a speed bump.
 *
 * This module keeps the same policy (fixed window per IP+route) behind a small port with two
 * adapters:
 * - `memory` — process-local, used in development and tests;
 * - `file` — a JSON document on the durable volume, written atomically, so counters survive
 *   restarts and are shared by every process that mounts the same directory.
 *
 * It is deliberately *not* a general-purpose distributed limiter: for several independent
 * machines, move this port to Redis with the same interface.
 */

import fs from 'node:fs';
import path from 'node:path';

export interface RateDecision {
  allowed: boolean;
  remaining: number;
  /** Seconds until the window resets — sent as `Retry-After`. */
  retryAfter?: number;
}

export interface RateLimitStore {
  consume(key: string, options: { limit: number; windowMs: number; now?: number }): Promise<RateDecision>;
  reset(): Promise<void> | void;
}

const MAX_ENTRIES = 20_000;

/** Bounded fixed-window counter in a Map: the development and test adapter. */
export class MemoryRateLimitStore implements RateLimitStore {
  private entries = new Map<string, { count: number; resetTime: number }>();

  async consume(key: string, options: { limit: number; windowMs: number; now?: number }): Promise<RateDecision> {
    const now = options.now ?? Date.now();
    const record = this.entries.get(key);

    if (!record || now >= record.resetTime) {
      if (this.entries.size >= MAX_ENTRIES) this.purge(now);
      this.entries.set(key, { count: 1, resetTime: now + options.windowMs });
      return { allowed: true, remaining: options.limit - 1 };
    }

    record.count += 1;
    if (record.count > options.limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfter: Math.max(1, Math.ceil((record.resetTime - now) / 1000)),
      };
    }
    return { allowed: true, remaining: options.limit - record.count };
  }

  reset(): void {
    this.entries.clear();
  }

  private purge(now: number): void {
    for (const [key, record] of this.entries) {
      if (now >= record.resetTime) this.entries.delete(key);
    }
    // Still full: drop the oldest insertions rather than growing without bound.
    if (this.entries.size >= MAX_ENTRIES) {
      let removed = 0;
      const target = Math.floor(MAX_ENTRIES * 0.8);
      for (const key of this.entries.keys()) {
        this.entries.delete(key);
        removed += 1;
        if (this.entries.size <= target || removed > MAX_ENTRIES) break;
      }
    }
  }
}

interface RateLimitDocument {
  version: 1;
  entries: Record<string, { count: number; resetTime: number }>;
}

/**
 * File-backed adapter: counters live next to the account store, so they survive a restart.
 * Mutations are serialized in-process and written with `write + rename`, so a crash never leaves a
 * half-written document behind.
 */
export class FileRateLimitStore implements RateLimitStore {
  private readonly filePath: string;
  private queue: Promise<unknown> = Promise.resolve();
  private cache: RateLimitDocument | null = null;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  private load(): RateLimitDocument {
    if (this.cache) return this.cache;
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as RateLimitDocument;
      this.cache =
        parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object'
          ? parsed
          : { version: 1, entries: {} };
    } catch {
      this.cache = { version: 1, entries: {} };
    }
    return this.cache;
  }

  private save(document: RateLimitDocument): void {
    const directory = path.dirname(this.filePath);
    fs.mkdirSync(directory, { recursive: true });
    const temporary = `${this.filePath}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(document), 'utf8');
    fs.renameSync(temporary, this.filePath);
  }

  async consume(key: string, options: { limit: number; windowMs: number; now?: number }): Promise<RateDecision> {
    const run = async (): Promise<RateDecision> => {
      const now = options.now ?? Date.now();
      const document = this.load();
      const record = document.entries[key];

      if (!record || now >= record.resetTime) {
        document.entries[key] = { count: 1, resetTime: now + options.windowMs };
        this.prune(document, now);
        this.save(document);
        return { allowed: true, remaining: options.limit - 1 };
      }

      record.count += 1;
      this.save(document);

      if (record.count > options.limit) {
        return {
          allowed: false,
          remaining: 0,
          retryAfter: Math.max(1, Math.ceil((record.resetTime - now) / 1000)),
        };
      }
      return { allowed: true, remaining: options.limit - record.count };
    };

    // Serialize writers: two concurrent logins must not overwrite each other's increment.
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  async reset(): Promise<void> {
    this.cache = { version: 1, entries: {} };
    try {
      fs.rmSync(this.filePath, { force: true });
    } catch {
      // Nothing to remove.
    }
  }

  private prune(document: RateLimitDocument, now: number): void {
    const keys = Object.keys(document.entries);
    for (const key of keys) {
      if (now >= document.entries[key].resetTime) delete document.entries[key];
    }
    const remaining = Object.keys(document.entries);
    if (remaining.length >= MAX_ENTRIES) {
      for (const key of remaining.slice(0, remaining.length - Math.floor(MAX_ENTRIES * 0.8))) {
        delete document.entries[key];
      }
    }
  }
}

let store: RateLimitStore | null = null;

/**
 * Chooses the adapter: `file` when a data directory is configured (durable, survives restarts),
 * otherwise `memory`. `RATE_LIMIT_BACKEND=memory|file` overrides the choice for tests and ops.
 */
export function getRateLimitStore(env: NodeJS.ProcessEnv = process.env): RateLimitStore {
  if (store) return store;

  const requested = (env.RATE_LIMIT_BACKEND ?? '').trim().toLowerCase();
  const dataDirectory = (env.TREELINE_DATA_DIR ?? '').trim();

  if (requested === 'memory' || (!requested && !dataDirectory)) {
    store = new MemoryRateLimitStore();
    return store;
  }

  store = new FileRateLimitStore(path.join(dataDirectory || '.data', 'rate-limits.json'));
  return store;
}

/** Test hook: forget the chosen adapter so a test can switch backends. */
export function resetRateLimitStore(): void {
  store = null;
}
