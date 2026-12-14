import { describe, it, expect, beforeEach } from 'vitest';
import {
  AuditLogger,
  redactAuditDetails,
  redactAuditText,
} from '@/core/transport/audit-logger';

describe('Audit journal', () => {
  beforeEach(() => {
    localStorage.clear();
    AuditLogger.clear();
    localStorage.clear();
  });

  it('redacts secrets from messages', () => {
    expect(redactAuditText('Authorization: Bearer abcdef1234567890xyz')).not.toContain('abcdef1234567890xyz');
    expect(
      redactAuditText('token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U')
    ).not.toContain('eyJhbGciOiJIUzI1NiJ9');
  });

  it('redacts sensitive detail keys but keeps the rest', () => {
    const details = redactAuditDetails({
      password: 'hunter2',
      apiKey: 'sk-live-123',
      nested: { refreshToken: 'abc' },
      hikerId: 'h1',
      hops: 2,
    });

    expect(details).toEqual({
      password: '[redacted]',
      apiKey: '[redacted]',
      nested: { refreshToken: '[redacted]' },
      hikerId: 'h1',
      hops: 2,
    });
  });

  it('caps long messages instead of storing them whole', () => {
    const entry = AuditLogger.log('TRANSPORT', 'x'.repeat(2000));
    expect(entry.message.length).toBeLessThanOrEqual(501);
    expect(entry.message.endsWith('…')).toBe(true);
  });

  it('keeps a bounded rolling window in storage', () => {
    for (let index = 0; index < 260; index += 1) {
      AuditLogger.log('GPS', `точка ${index}`);
    }

    const stored = JSON.parse(localStorage.getItem('treeline_audit_log') ?? '[]');
    expect(stored.length).toBeLessThanOrEqual(200);
    expect(AuditLogger.getEntries().length).toBeLessThanOrEqual(200);
    // Newest first, oldest dropped.
    expect(stored[0].message).toBe('точка 259');
  });

  it('never throws when storage is full', () => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new DOMException('QuotaExceededError');
    };

    try {
      expect(() => AuditLogger.log('SECURITY', 'запись при переполненном хранилище')).not.toThrow();
      // The in-memory journal still works.
      expect(AuditLogger.getEntries().some((entry) => entry.message.includes('переполненном'))).toBe(true);
    } finally {
      Storage.prototype.setItem = original;
    }
  });

  it('stores redacted values, not the originals', () => {
    AuditLogger.log('AUTH', 'вход', { password: 'hunter2', email: 'a@b.c' });
    const stored = localStorage.getItem('treeline_audit_log') ?? '';
    expect(stored).not.toContain('hunter2');
    expect(stored).toContain('a@b.c');
  });
});
