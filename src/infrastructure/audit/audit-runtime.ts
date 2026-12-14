/**
 * @fileoverview Audit runtime: one journal per process, chosen from the environment.
 *
 * The journal is durable when a data directory exists (JSONL on the volume, rotated by size) and
 * in-memory otherwise, which keeps tests and serverless previews working without pretending that
 * their history survives.
 */

import path from 'node:path';
import { InMemoryAuditJournal, type AuditJournal } from '@/core/security/audit/audit-journal';
import { FileAuditJournal } from './file-audit-journal';
import { resolveDataDirectory } from '@/infrastructure/config/paths';

declare global {
  // eslint-disable-next-line no-var
  var __treeline_audit_journal__: AuditJournal | undefined;
}

export function getAuditJournal(): AuditJournal {
  const existing = globalThis.__treeline_audit_journal__;
  if (existing) return existing;

  const configured = (process.env.AUDIT_JOURNAL ?? '').trim().toLowerCase();
  let journal: AuditJournal;

  if (configured === 'memory') {
    journal = new InMemoryAuditJournal();
  } else {
    try {
      journal = new FileAuditJournal({ directory: resolveDataDirectory() });
    } catch {
      journal = new InMemoryAuditJournal();
    }
  }

  globalThis.__treeline_audit_journal__ = journal;
  return journal;
}

/** Test hook: forget the process-wide journal so a test can use a fresh directory. */
export function resetAuditJournal(): void {
  globalThis.__treeline_audit_journal__ = undefined;
}

export function auditJournalPath(): string {
  return path.join(resolveDataDirectory(), 'audit-events.jsonl');
}
