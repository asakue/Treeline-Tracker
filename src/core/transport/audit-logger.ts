/**
 * @fileoverview Real-Time Audit Event Logger
 * Conforms to FR-025: Transparent event audit stream [GPS], [SECURITY], [TRANSPORT], [OCC], [SOS], [AUTH], [DEMO]
 *
 * The journal is kept in `localStorage` for offline forensics, which used to be an unbounded write
 * of whatever the caller passed in: a long session could exhaust the 5 MB quota and a careless log
 * line could persist a token or a password. Now the journal is bounded, redacted and it never throws
 * on quota errors (audit item P2).
 */

import { AuditLogEntry } from '../domain/types';

type AuditListener = (entry: AuditLogEntry) => void;

/** Keys whose values must never reach storage, the UI or an exported report. */
const SENSITIVE_KEY_PATTERN = /pass(word)?|secret|token|authorization|cookie|api[-_]?key|jwt/i;
/** Values that look like bearer tokens or JWTs. */
const SENSITIVE_VALUE_PATTERN = /\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}|Bearer\s+[A-Za-z0-9._-]{10,})\b/;
const REDACTED = '[redacted]';
const MAX_MESSAGE_LENGTH = 500;

export function redactAuditText(text: string): string {
  const redacted = text.replace(SENSITIVE_VALUE_PATTERN, REDACTED);
  return redacted.length > MAX_MESSAGE_LENGTH
    ? `${redacted.slice(0, MAX_MESSAGE_LENGTH)}…`
    : redacted;
}

export function redactAuditDetails(
  details: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!details) return details;

  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      safe[key] = REDACTED;
      continue;
    }
    if (typeof value === 'string') {
      safe[key] = redactAuditText(value);
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      safe[key] = redactAuditDetails(value as Record<string, unknown>);
      continue;
    }
    safe[key] = value;
  }
  return safe;
}

class AuditLoggerService {
  private entries: AuditLogEntry[] = [];
  private listeners: Set<AuditListener> = new Set();
  /** Entries kept in memory and in storage — the journal is a rolling window, not a growing file. */
  private maxEntries = 200;
  private storageKey = 'treeline_audit_log';

  constructor() {
    this.loadFromStorage();
  }

  private isClient(): boolean {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  }

  private loadFromStorage() {
    if (!this.isClient()) return;
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.entries = parsed.slice(0, this.maxEntries);
        }
      }
    } catch {
      // Ignore parse failure: an unreadable journal must not break the application.
    }
  }

  private persist() {
    if (!this.isClient()) return;
    const serialized = JSON.stringify(this.entries.slice(0, this.maxEntries));
    try {
      localStorage.setItem(this.storageKey, serialized);
    } catch {
      // Quota exceeded: drop the oldest half and retry once, then give up silently.
      try {
        this.entries = this.entries.slice(0, Math.floor(this.maxEntries / 2));
        localStorage.setItem(this.storageKey, JSON.stringify(this.entries));
      } catch {
        // Storage is unusable (private mode, quota 0); keep the in-memory journal only.
      }
    }
  }

  public log(
    category: AuditLogEntry['category'],
    message: string,
    details?: Record<string, unknown>
  ): AuditLogEntry {
    const entry: AuditLogEntry = {
      id: `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: Date.now(),
      category,
      message: redactAuditText(message),
      details: redactAuditDetails(details),
    };

    this.entries.unshift(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries = this.entries.slice(0, this.maxEntries);
    }

    this.persist();
    this.notify(entry);
    return entry;
  }

  public getEntries(category?: AuditLogEntry['category']): AuditLogEntry[] {
    if (category) {
      return this.entries.filter((e) => e.category === category);
    }
    return [...this.entries];
  }

  public clear() {
    this.entries = [];
    if (this.isClient()) {
      localStorage.removeItem(this.storageKey);
    }
    this.log('AUTH', 'Журнал аудита очищен оператором');
  }

  public subscribe(listener: AuditListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(entry: AuditLogEntry) {
    this.listeners.forEach((listener) => {
      try {
        listener(entry);
      } catch (e) {
        console.warn('Audit listener error:', e);
      }
    });
  }
}

export const AuditLogger = new AuditLoggerService();
