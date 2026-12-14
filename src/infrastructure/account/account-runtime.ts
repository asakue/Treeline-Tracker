/**
 * @fileoverview Composition root for account-level operations (export, deletion, audit reads).
 *
 * Keeps the route handlers to a few lines and gives tests one place to swap the data store and the
 * journal, the same way `auth-runtime` does for the auth service.
 */

import { getAuditJournal } from '@/infrastructure/audit/audit-runtime';
import { getServerDataStore as getDataStore } from '@/infrastructure/persistence/server-data-runtime';
import type { AuditEventInput, AuditJournal } from '@/core/security/audit/audit-journal';
import type { ServerDataStore } from '@/core/data/server-data-store';

export function getServerDataStore(): ServerDataStore {
  return getDataStore();
}

/** The journal can be unavailable in a misconfigured deployment; callers degrade gracefully. */
export function getAuthJournalSafe(): AuditJournal | null {
  try {
    return getAuditJournal();
  } catch {
    return null;
  }
}

export async function recordAccountEvent(event: AuditEventInput): Promise<void> {
  const journal = getAuthJournalSafe();
  if (!journal) return;
  try {
    await journal.append(event);
  } catch {
    // Accounting for an action must never fail the action itself.
  }
}
