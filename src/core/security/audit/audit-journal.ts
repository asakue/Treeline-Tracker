/**
 * @fileoverview Server-side audit journal (port + policy).
 *
 * Until now security events existed only in the browser (`AuditLogger` writes to `localStorage`) and
 * in a `console.info` line on the server. That is fine for a demo and useless for operations: nobody
 * can answer "who deleted this account three days ago", and losing the tab loses the evidence.
 *
 * This module defines what an audit record is, what must never be stored in it, and the port that
 * storage adapters implement. Rules:
 * - an event names *what* happened and *who* did it, never the secret involved;
 * - free-form details pass through a redactor (tokens, passwords, cookies are dropped);
 * - the journal is append-only from the application's point of view: there is deliberately no
 *   update or delete operation, so an attacker with an app session cannot rewrite history.
 */

import type { UserRole } from '@/core/domain/types';

export type AuditAction =
  | 'auth.register'
  | 'auth.login'
  | 'auth.login_failed'
  | 'auth.logout'
  | 'auth.guest'
  | 'auth.password_reset_requested'
  | 'auth.password_reset_completed'
  | 'mfa.enrollment_started'
  | 'mfa.enrollment_failed'
  | 'mfa.enabled'
  | 'mfa.verified'
  | 'mfa.verification_failed'
  | 'mfa.disabled'
  | 'account.exported'
  | 'account.deleted'
  | 'audit.read';

export type AuditOutcome = 'success' | 'failure';

export type AuditDetailValue = string | number | boolean | null;

export interface AuditEvent {
  id: string;
  /** Epoch milliseconds when the server recorded the event. */
  at: number;
  action: AuditAction;
  outcome: AuditOutcome;
  actorId: string | null;
  actorRole: UserRole | null;
  anonymous: boolean;
  ipAddress: string | null;
  userAgent?: string | null;
  /** The object of the action (another account, a resource id). */
  target?: string | null;
  /** Redacted, bounded context: reasons, counts, booleans. Never secrets. */
  detail?: Record<string, AuditDetailValue>;
}

export type AuditEventInput = Omit<AuditEvent, 'id' | 'at'>;

export interface AuditQuery {
  limit?: number;
  /** Only events at or after this moment. */
  sinceMs?: number;
  action?: AuditAction;
  actorId?: string;
}

export interface AuditJournal {
  append(event: AuditEventInput): Promise<AuditEvent>;
  list(query?: AuditQuery): Promise<AuditEvent[]>;
}

export const SENSITIVE_KEY_PATTERN = /pass(word)?|secret|token|authorization|cookie|api[_-]?key|jwt|otp|code/i;
const MAX_STRING_LENGTH = 200;
const MAX_DETAIL_KEYS = 12;

/**
 * Keeps an audit detail understandable while making sure it cannot become a secret store.
 * Values under sensitive keys are replaced, long strings are truncated, and the key count is capped.
 */
export function redactDetail(
  detail: Record<string, unknown> | undefined
): Record<string, AuditDetailValue> | undefined {
  if (!detail) return undefined;

  const output: Record<string, AuditDetailValue> = {};
  let keys = 0;

  for (const [key, rawValue] of Object.entries(detail)) {
    if (keys >= MAX_DETAIL_KEYS) break;
    if (rawValue === undefined) continue;

    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = '[redacted]';
      keys += 1;
      continue;
    }

    if (typeof rawValue === 'string') {
      output[key] = rawValue.length > MAX_STRING_LENGTH ? `${rawValue.slice(0, MAX_STRING_LENGTH)}…` : rawValue;
    } else if (typeof rawValue === 'number' || typeof rawValue === 'boolean' || rawValue === null) {
      output[key] = rawValue;
    } else {
      output[key] = '[object]';
    }
    keys += 1;
  }

  return Object.keys(output).length > 0 ? output : undefined;
}

/** In-memory journal: deterministic tests and serverless runs without a data directory. */
export class InMemoryAuditJournal implements AuditJournal {
  private events: AuditEvent[] = [];
  private readonly capacity: number;

  constructor(capacity = 1000) {
    this.capacity = capacity;
  }

  async append(event: AuditEventInput): Promise<AuditEvent> {
    const record: AuditEvent = {
      ...event,
      id: `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      at: Date.now(),
      detail: redactDetail(event.detail),
    };
    this.events.push(record);
    if (this.events.length > this.capacity) {
      this.events.splice(0, this.events.length - this.capacity);
    }
    return record;
  }

  async list(query: AuditQuery = {}): Promise<AuditEvent[]> {
    const limit = Math.min(Math.max(query.limit ?? 100, 1), 1000);
    return this.events
      .filter((event) => matches(event, query))
      .slice(-limit)
      .reverse();
  }
}

export function matches(event: AuditEvent, query: AuditQuery): boolean {
  if (query.action && event.action !== query.action) return false;
  if (query.actorId && event.actorId !== query.actorId) return false;
  if (typeof query.sinceMs === 'number' && event.at < query.sinceMs) return false;
  return true;
}
