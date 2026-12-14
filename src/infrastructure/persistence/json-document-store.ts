/**
 * @fileoverview Atomic JSON Document Store (durability primitive)
 *
 * Shared persistence primitive for server-side state. Guarantees:
 * - **atomic writes**: serialized payload → `<file>.tmp` (fsync) → `rename`, so a crash
 *   never leaves a half-written document behind;
 * - **serialized mutations**: read-modify-write cycles are queued, so concurrent requests
 *   can never interleave and lose updates;
 * - **external change detection**: the file mtime is checked before every read/mutation, so
 *   a second process (or an operator edit) is picked up instead of silently overwritten;
 * - **corruption recovery**: an unreadable document is preserved as `<file>.corrupt-<ts>`
 *   and replaced with an empty one, keeping the service available.
 *
 * Reads return deep copies: callers may never mutate cached state by accident.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

export interface JsonDocumentStoreOptions<T> {
  /** Directory that holds the document (created on demand). */
  dataDirectory: string;
  /** File name inside `dataDirectory`. */
  fileName: string;
  /** Schema version persisted in the document; a mismatch is treated as corruption. */
  version: number;
  /** Factory for an empty document. */
  createEmpty: () => T;
  /** Structural guard for a parsed document of this version. */
  isDocument: (value: unknown) => value is T;
  /** Optional diagnostic hook (defaults to `console.error`). */
  onRecovery?: (message: string) => void;
}

export class JsonDocumentStore<T extends { version: number }> {
  private readonly filePath: string;
  private readonly temporaryPath: string;
  private readonly directory: string;
  private cache: T | null = null;
  private loadedMtimeMs = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: JsonDocumentStoreOptions<T>) {
    this.directory = options.dataDirectory;
    this.filePath = path.join(options.dataDirectory, options.fileName);
    this.temporaryPath = `${this.filePath}.tmp`;
  }

  /** Path of the persisted document (for diagnostics and tests). */
  get path(): string {
    return this.filePath;
  }

  private async statMtime(): Promise<number> {
    try {
      const stats = await fs.stat(this.filePath);
      return stats.mtimeMs;
    } catch {
      return 0;
    }
  }

  private async loadFromDisk(): Promise<T> {
    const mtime = await this.statMtime();
    if (mtime === 0) {
      this.cache = this.options.createEmpty();
      this.loadedMtimeMs = 0;
      return this.cache;
    }

    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!this.options.isDocument(parsed) || parsed.version !== this.options.version) {
        throw new Error('UNSUPPORTED_DOCUMENT_SHAPE');
      }
      this.cache = parsed;
      this.loadedMtimeMs = mtime;
      return parsed;
    } catch (error) {
      const recovery = this.options.onRecovery ?? ((message: string) => console.error(message));
      try {
        await fs.rename(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
      } catch {
        // Read-only volume: keep serving from memory instead of failing every request.
      }
      recovery(
        `[json-store] Документ ${this.options.fileName} повреждён (${(error as Error).message}); ` +
          'сохранён как .corrupt-* и заменён пустым.'
      );
      this.cache = this.options.createEmpty();
      this.loadedMtimeMs = mtime;
      return this.cache;
    }
  }

  /** Reloads the document when another writer changed the file since our last read. */
  private async ensureFresh(): Promise<T> {
    const mtime = await this.statMtime();
    if (this.cache && mtime === this.loadedMtimeMs) return this.cache;
    return this.loadFromDisk();
  }

  private async persist(document: T): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const payload = JSON.stringify(document, null, 2);

    const handle = await fs.open(this.temporaryPath, 'w', 0o600);
    try {
      await handle.writeFile(payload, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }

    await fs.rename(this.temporaryPath, this.filePath);
    this.loadedMtimeMs = await this.statMtime();
  }

  async read(): Promise<T> {
    const document = await this.ensureFresh();
    return structuredClone(document);
  }

  /**
   * Runs a read-modify-write cycle under the store's queue and persists the result.
   * If the mutator throws, nothing is written and the error propagates unchanged.
   */
  async mutate<R>(mutator: (document: T) => R | Promise<R>): Promise<R> {
    const run = async (): Promise<R> => {
      const document = await this.ensureFresh();
      const result = await mutator(document);
      await this.persist(document);
      return result;
    };

    const chained = this.queue.then(run, run);
    this.queue = chained.then(
      () => undefined,
      () => undefined
    );
    return chained;
  }
}
