/**
 * @fileoverview File-backed audit journal: newline-delimited JSON on the durable volume.
 *
 * Append-only by construction: `fs.appendFile` under a serialized queue, with size-based rotation.
 * A single corrupt line (for example a process killed mid-write) is skipped while reading instead of
 * failing the whole journal — audit history must degrade, never disappear entirely.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  matches,
  redactDetail,
  type AuditEvent,
  type AuditEventInput,
  type AuditJournal,
  type AuditQuery,
} from '@/core/security/audit/audit-journal';

export interface FileAuditJournalOptions {
  directory: string;
  /** Rotate when the active file passes this size. */
  maxFileBytes?: number;
  /** How many rotated files to keep next to the active one. */
  keepFiles?: number;
}

const FILE_NAME = 'audit-events.jsonl';

export class FileAuditJournal implements AuditJournal {
  private readonly directory: string;
  private readonly maxFileBytes: number;
  private readonly keepFiles: number;
  private queue: Promise<unknown> = Promise.resolve();
  private counter = 0;

  constructor(options: FileAuditJournalOptions) {
    this.directory = options.directory;
    this.maxFileBytes = options.maxFileBytes ?? 2 * 1024 * 1024;
    this.keepFiles = options.keepFiles ?? 4;
  }

  private get activePath(): string {
    return path.join(this.directory, FILE_NAME);
  }

  private rotatedPath(index: number): string {
    return `${this.activePath}.${index}`;
  }

  async append(input: AuditEventInput): Promise<AuditEvent> {
    const event: AuditEvent = {
      ...input,
      id: `evt_${Date.now().toString(36)}_${(this.counter += 1).toString(36)}`,
      at: Date.now(),
      detail: redactDetail(input.detail),
    };

    const run = async (): Promise<AuditEvent> => {
      try {
        fs.mkdirSync(this.directory, { recursive: true });
        this.rotateIfNeeded();
        fs.appendFileSync(this.activePath, `${JSON.stringify(event)}\n`, 'utf8');
      } catch (error) {
        // Losing the record must not break the request that was being audited.
        console.error('[audit] Не удалось записать событие журнала:', error instanceof Error ? error.message : error);
      }
      return event;
    };

    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  async list(query: AuditQuery = {}): Promise<AuditEvent[]> {
    const limit = Math.min(Math.max(query.limit ?? 100, 1), 1000);
    const collected: AuditEvent[] = [];

    // Newest file first so a small `limit` reads only what it needs.
    for (const file of this.readableFiles()) {
      let content: string;
      try {
        content = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }

      const lines = content.split('\n');
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index].trim();
        if (!line) continue;
        let event: AuditEvent;
        try {
          event = JSON.parse(line) as AuditEvent;
        } catch {
          continue; // Truncated line after a crash: skip it, keep the rest.
        }
        if (!event?.id || !event.action || typeof event.at !== 'number') continue;
        if (!matches(event, query)) continue;
        collected.push(event);
        if (collected.length >= limit) return collected;
      }
    }

    return collected;
  }

  private readableFiles(): string[] {
    const files: string[] = [];
    for (let index = this.keepFiles; index >= 1; index -= 1) {
      const candidate = this.rotatedPath(index);
      if (fs.existsSync(candidate)) files.push(candidate);
    }
    if (fs.existsSync(this.activePath)) files.push(this.activePath);
    return files.reverse();
  }

  private rotateIfNeeded(): void {
    let size = 0;
    try {
      size = fs.statSync(this.activePath).size;
    } catch {
      return; // No active file yet.
    }
    if (size < this.maxFileBytes) return;

    // audit-events.jsonl.N → N+1, dropping the oldest beyond `keepFiles`.
    for (let index = this.keepFiles; index >= 1; index -= 1) {
      const source = index === 1 ? this.activePath : this.rotatedPath(index - 1);
      const target = this.rotatedPath(index);
      if (!fs.existsSync(source)) continue;
      try {
        fs.renameSync(source, target);
      } catch {
        // Rotation is best-effort; the active file keeps growing rather than losing records.
      }
    }
  }
}
