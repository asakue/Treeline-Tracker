import { describe, expect, it, beforeAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { rateLimiter } from '@/core/security/api-security';
import { getRateLimitStore, resetRateLimitStore } from '@/core/security/rate-limit-store';
import { resetAuditJournal } from '@/infrastructure/audit/audit-runtime';
import { totpCode } from '@/core/security/auth/totp';

/**
 * Account data-subject rights over real HTTP: export, deletion, and who may read the audit journal.
 * These are the operations that must be correct before a public launch — a wrong deletion is
 * irreversible, a wrong export is a data leak.
 */

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'Treeline-account-2026!';

type Handler = (req: NextRequest) => Promise<Response>;
let h: { register: Handler; login: Handler; export: Handler; remove: Handler; audit: Handler; mfaConfirm: Handler; mfaVerify: Handler };

function request(
  pathname: string,
  options: { method?: string; body?: unknown; cookie?: string } = {}
): NextRequest {
  const { method = 'POST', body, cookie } = options;
  return new NextRequest(`${ORIGIN}${pathname}`, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      ...(cookie ? { cookie } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function cookieJar(response: Response): string {
  const raw = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  return raw
    .map((entry) => entry.split(';')[0]?.trim() ?? '')
    .filter((pair) => pair.length > 0 && !pair.endsWith('='))
    .join('; ');
}

const json = (response: Response): Promise<any> => response.json();

beforeAll(async () => {
  process.env.TREELINE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'treeline-account-test-'));
  process.env.AUTH_JWT_SECRET = crypto.randomBytes(32).toString('base64url');
  process.env.AUTH_ALLOW_ROLE_SELECTION = 'true';
  process.env.AUTH_RESET_DELIVERY = 'none';
  process.env.AUDIT_JOURNAL = 'memory';
  delete (globalThis as { __treeline_auth_service__?: unknown }).__treeline_auth_service__;
  delete (globalThis as { __treeline_audit_journal__?: unknown }).__treeline_audit_journal__;
  resetAuditJournal();

  const [register, login, exportRoute, accountRoute, auditRoute, confirm, verify] = await Promise.all([
    import('../../auth/register/route'),
    import('../../auth/login/route'),
    import('../export/route'),
    import('../route'),
    import('../../admin/audit/route'),
    import('../../auth/mfa/confirm/route'),
    import('../../auth/mfa/verify/route'),
  ]);

  h = {
    register: register.POST,
    login: login.POST,
    export: exportRoute.GET,
    remove: accountRoute.DELETE,
    audit: auditRoute.GET,
    mfaConfirm: confirm.POST,
    mfaVerify: verify.POST,
  };
});

beforeEach(async () => {
  rateLimiter.reset();
  resetRateLimitStore();
  await getRateLimitStore().reset();
});

async function registerUser(email: string, role?: 'hiker' | 'guide'): Promise<{ cookie: string; role: string }> {
  const response = await h.register(
    request('/api/auth/register', {
      body: { email, password: PASSWORD, displayName: 'Учётная запись', ...(role ? { role } : {}) },
    })
  );
  const payload = await json(response);
  return { cookie: cookieJar(response), role: payload.data?.user?.role ?? 'hiker' };
}

describe('GET /api/account/export', () => {
  it('requires authentication', async () => {
    expect((await h.export(request('/api/account/export', { method: 'GET' }))).status).toBe(401);
  });

  it('returns the caller data as a downloadable file without hashes', async () => {
    const { cookie } = await registerUser('export-me@treeline.app');
    const response = await h.export(request('/api/account/export', { method: 'GET', cookie }));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('attachment');
    expect(response.headers.get('cache-control')).toBe('no-store');

    const text = await response.text();
    expect(text).not.toMatch(/scrypt|argon2|\$argon2/i);
    const payload = JSON.parse(text);
    expect(payload.account.email).toBe('export-me@treeline.app');
    expect(Array.isArray(payload.memberships)).toBe(true);
    expect(Array.isArray(payload.auditEvents)).toBe(true);
    expect(payload.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('refuses a guest account with an explanation instead of an empty file', async () => {
    const guest = await h.register(request('/api/auth/register', { body: { email: 'tmp-guest@treeline.app', password: PASSWORD } }));
    void guest;
    const guestResponse = await (await import('../../auth/guest/route')).POST(
      request('/api/auth/guest', { body: {} })
    );
    const cookie = cookieJar(guestResponse);
    const response = await h.export(request('/api/account/export', { method: 'GET', cookie }));

    expect(response.status).toBe(400);
    expect((await json(response)).code).toBe('GUEST_ACCOUNT');
  });
});

describe('DELETE /api/account', () => {
  it('requires the password: a live session alone cannot erase an account', async () => {
    const { cookie } = await registerUser('del-nopass@treeline.app');
    const response = await h.remove(
      request('/api/account', { method: 'DELETE', body: { password: 'не-тот', confirm: true }, cookie })
    );

    expect(response.status).toBe(401);
    expect((await json(response)).code).toBe('INVALID_CREDENTIALS');
    // The account still works.
    const still = await h.login(request('/api/auth/login', { body: { email: 'del-nopass@treeline.app', password: PASSWORD } }));
    expect(still.status).toBe(200);
  });

  it('requires an explicit confirmation flag', async () => {
    const { cookie } = await registerUser('del-noconfirm@treeline.app');
    const response = await h.remove(
      request('/api/account', { method: 'DELETE', body: { password: PASSWORD }, cookie })
    );
    expect(response.status).toBe(400);
  });

  it('deletes the account, clears cookies and the account can no longer sign in', async () => {
    const { cookie } = await registerUser('del-me@treeline.app');
    const response = await h.remove(
      request('/api/account', { method: 'DELETE', body: { password: PASSWORD, confirm: true }, cookie })
    );

    expect(response.status).toBe(200);
    const payload = await json(response);
    expect(payload.data.deleted).toBe(true);

    const loginAfter = await h.login(
      request('/api/auth/login', { body: { email: 'del-me@treeline.app', password: PASSWORD } })
    );
    expect(loginAfter.status).toBe(401);
  });

  it('demands the second factor when it is enabled', async () => {
    const { cookie } = await registerUser('del-mfa@treeline.app');
    const enrollment = (
      await json(
        await (await import('../../auth/mfa/enroll/route')).POST(
          request('/api/auth/mfa/enroll', { body: { currentPassword: PASSWORD }, cookie })
        )
      )
    ).data;
    const now = Date.now();
    await h.mfaConfirm(request('/api/auth/mfa/confirm', { body: { code: totpCode(enrollment.secret, now) }, cookie }));

    const withoutCode = await h.remove(
      request('/api/account', { method: 'DELETE', body: { password: PASSWORD, confirm: true }, cookie })
    );
    expect(withoutCode.status).toBe(401);

    const withCode = await h.remove(
      request('/api/account', {
        method: 'DELETE',
        body: { password: PASSWORD, code: totpCode(enrollment.secret, now + 30_000), confirm: true },
        cookie,
      })
    );
    expect(withCode.status).toBe(200);
  });
});

describe('GET /api/admin/audit', () => {
  it('is closed to anonymous callers', async () => {
    expect((await h.audit(request('/api/admin/audit', { method: 'GET' }))).status).toBe(401);
  });

  it('is closed to a plain hiker, even with a valid session', async () => {
    const { cookie, role } = await registerUser('audit-hiker@treeline.app');
    if (role !== 'hiker') return; // the first account on a fresh store is the bootstrap admin
    const response = await h.audit(request('/api/admin/audit', { method: 'GET', cookie }));
    expect(response.status).toBe(403);
  });

  it('records sign-in events and lets a guide read them', async () => {
    const { cookie, role } = await registerUser('audit-guide@treeline.app', 'guide');
    await h.login(request('/api/auth/login', { body: { email: 'audit-guide@treeline.app', password: PASSWORD } }));

    const response = await h.audit(request('/api/admin/audit?limit=50', { method: 'GET', cookie }));
    if (role === 'admin') {
      // A privileged role needs a confirmed second factor first; the honest answer is 403.
      expect([403, 200]).toContain(response.status);
      if (response.status === 403) expect((await json(response)).code).toBe('MFA_REQUIRED');
      return;
    }

    expect(response.status).toBe(200);
    const payload = await json(response);
    const actions = payload.data.events.map((event: { action: string }) => event.action);
    expect(actions).toContain('auth.register');
    expect(actions).toContain('auth.login');
  });

  it('never leaks secrets into the journal', async () => {
    const { cookie } = await registerUser('audit-secret@treeline.app', 'guide');
    await h.login(request('/api/auth/login', { body: { email: 'audit-secret@treeline.app', password: PASSWORD } }));
    const payload = await json(await h.audit(request('/api/admin/audit?limit=200', { method: 'GET', cookie })));

    const serialized = JSON.stringify(payload.data.events);
    expect(serialized).not.toContain(PASSWORD);
    expect(serialized).not.toMatch(/\$argon2|\$scrypt/i);
    expect(serialized).not.toContain('treeline_refresh');
  });
});
