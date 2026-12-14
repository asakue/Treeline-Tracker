import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  InMemoryAuditJournal,
  matches,
  redactDetail,
  type AuditEventInput,
} from '@/core/security/audit/audit-journal';
import { FileAuditJournal } from '@/infrastructure/audit/file-audit-journal';

function event(overrides: Partial<AuditEventInput> = {}): AuditEventInput {
  return {
    action: 'auth.login',
    outcome: 'success',
    actorId: 'user-1',
    actorRole: 'guide',
    anonymous: false,
    ipAddress: '203.0.113.7',
    ...overrides,
  };
}

describe('redactDetail', () => {
  it('replaces values under sensitive keys instead of storing them', () => {
    const redacted = redactDetail({
      password: 'hunter2',
      token: 'eyJhbGciOi...',
      authorization: 'Bearer abc',
      cookie: 'treeline_access=...',
      api_key: 're_live_1',
      jwt: 'x',
      otp: '123456',
      code: '654321',
    });

    expect(redacted).toBeDefined();
    for (const value of Object.values(redacted ?? {})) {
      expect(value).toBe('[redacted]');
    }
  });

  it('keeps harmless context but truncates long strings and caps the key count', () => {
    const redacted = redactDetail({
      reason: 'locked_out',
      count: 3,
      ok: true,
      nothing: null,
      long: 'x'.repeat(500),
      ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, i])),
    });

    expect(redacted?.reason).toBe('locked_out');
    expect(redacted?.count).toBe(3);
    expect(String(redacted?.long)).toContain('…');
    expect(Object.keys(redacted ?? {}).length).toBeLessThanOrEqual(12);
  });

  it('drops nested objects rather than serializing something unexpected', () => {
    expect(redactDetail({ nested: { a: 1 } })?.nested).toBe('[object]');
  });

  it('returns undefined for an empty or missing detail', () => {
    expect(redactDetail(undefined)).toBeUndefined();
    expect(redactDetail({})).toBeUndefined();
  });
});

describe('InMemoryAuditJournal', () => {
  it('appends events with an id, a timestamp and redacted detail', async () => {
    const journal = new InMemoryAuditJournal();
    const stored = await journal.append(event({ detail: { password: 'secret', reason: 'ok' } }));

    expect(stored.id).toMatch(/^evt_/);
    expect(stored.at).toBeGreaterThan(0);
    expect(stored.detail).toEqual({ password: '[redacted]', reason: 'ok' });
  });

  it('returns newest first and honours filters', async () => {
    const journal = new InMemoryAuditJournal();
    await journal.append(event({ action: 'auth.login' }));
    await journal.append(event({ action: 'auth.login_failed', outcome: 'failure' }));
    await journal.append(event({ action: 'account.deleted', actorId: 'user-2' }));

    const all = await journal.list();
    expect(all[0].action).toBe('account.deleted');

    const failures = await journal.list({ action: 'auth.login_failed' });
    expect(failures).toHaveLength(1);
    expect(failures[0].outcome).toBe('failure');

    const onlyUser2 = await journal.list({ actorId: 'user-2' });
    expect(onlyUser2).toHaveLength(1);
  });

  it('keeps memory bounded under a flood of events', async () => {
    const journal = new InMemoryAuditJournal(10);
    for (let i = 0; i < 25; i += 1) await journal.append(event({ detail: { i } }));
    const listed = await journal.list({ limit: 100 });
    expect(listed).toHaveLength(10);
    expect(listed[0].detail?.i).toBe(24);
  });
});

describe('matches', () => {
  const base = { ...event(), id: 'x', at: 1000 };
  it('filters by action, actor and time', () => {
    expect(matches(base, { action: 'auth.login' })).toBe(true);
    expect(matches(base, { action: 'auth.logout' })).toBe(false);
    expect(matches(base, { actorId: 'user-1' })).toBe(true);
    expect(matches(base, { actorId: 'user-9' })).toBe(false);
    expect(matches(base, { sinceMs: 500 })).toBe(true);
    expect(matches(base, { sinceMs: 2000 })).toBe(false);
  });
});

describe('FileAuditJournal', () => {
  let directory = '';

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'treeline-audit-'));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('writes newline-delimited JSON that survives a restart', async () => {
    const first = new FileAuditJournal({ directory });
    await first.append(event({ action: 'auth.login' }));
    await first.append(event({ action: 'account.deleted', actorId: 'user-9' }));

    // A new instance on the same volume is what a redeploy looks like.
    const second = new FileAuditJournal({ directory });
    const events = await second.list();
    expect(events).toHaveLength(2);
    expect(events[0].action).toBe('account.deleted');
    expect(fs.readFileSync(path.join(directory, 'audit-events.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('skips a truncated line instead of losing the rest of the journal', async () => {
    const journal = new FileAuditJournal({ directory });
    await journal.append(event({ action: 'auth.login' }));
    fs.appendFileSync(path.join(directory, 'audit-events.jsonl'), '{"broken": \n', 'utf8');
    await journal.append(event({ action: 'mfa.verified' }));

    const events = await journal.list();
    expect(events.map((e) => e.action)).toEqual(['mfa.verified', 'auth.login']);
  });

  it('rotates by size and keeps reading the older file', async () => {
    const journal = new FileAuditJournal({ directory, maxFileBytes: 400, keepFiles: 2 });
    for (let i = 0; i < 12; i += 1) {
      await journal.append(event({ detail: { i, pad: 'x'.repeat(40) } }));
    }

    const files = fs.readdirSync(directory);
    expect(files.some((name) => name === 'audit-events.jsonl')).toBe(true);
    expect(files.some((name) => name.startsWith('audit-events.jsonl.'))).toBe(true);

    const events = await journal.list({ limit: 100 });
    expect(events.length).toBeGreaterThan(5);
    expect(events[0].detail?.i).toBe(11);
  });

  it('never throws when the directory is not writable; the request must still succeed', async () => {
    const journal = new FileAuditJournal({ directory: path.join(directory, 'nested', 'deeper') });
    await expect(journal.append(event())).resolves.toMatchObject({ action: 'auth.login' });
  });

  it('respects limit and action filters', async () => {
    const journal = new FileAuditJournal({ directory });
    for (let i = 0; i < 5; i += 1) await journal.append(event({ action: i % 2 === 0 ? 'auth.login' : 'mfa.verified' }));

    expect(await journal.list({ limit: 2 })).toHaveLength(2);
    const logins = await journal.list({ action: 'auth.login', limit: 10 });
    expect(logins.every((e) => e.action === 'auth.login')).toBe(true);
    expect(logins).toHaveLength(3);
  });
});
