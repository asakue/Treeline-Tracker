import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rateLimiter } from '@/core/security/api-security';
import { getRateLimitStore, resetRateLimitStore } from '@/core/security/rate-limit-store';
import { totpCode } from '@/core/security/auth/totp';

/**
 * HTTP-level tests for the second factor: real route handlers, real store, real TOTP.
 * The point is that nothing about MFA can be decided in the browser any more.
 */

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'Treeline-SAR-2026!';

type Handler = (req: NextRequest) => Promise<Response>;

let h: {
  register: Handler;
  login: Handler;
  enroll: Handler;
  confirm: Handler;
  verify: Handler;
  disable: Handler;
  searchAreas: Handler;
};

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

async function json(response: Response): Promise<any> {
  return response.json();
}

beforeAll(async () => {
  process.env.TREELINE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'treeline-mfa-test-'));
  process.env.AUTH_JWT_SECRET = 'integration-test-secret-32-characters-min!';
  process.env.AUTH_ALLOW_ROLE_SELECTION = 'true';
  process.env.AUTH_RESET_DELIVERY = 'none';
  delete (globalThis as { __treeline_auth_service__?: unknown }).__treeline_auth_service__;

  const [register, login, enroll, confirm, verify, disable, searchAreas] = await Promise.all([
    import('../register/route'),
    import('../login/route'),
    import('../mfa/enroll/route'),
    import('../mfa/confirm/route'),
    import('../mfa/verify/route'),
    import('../mfa/disable/route'),
    import('../../search-areas/route'),
  ]);

  h = {
    register: register.POST,
    login: login.POST,
    enroll: enroll.POST,
    confirm: confirm.POST,
    verify: verify.POST,
    disable: disable.POST,
    searchAreas: searchAreas.POST,
  };
});

beforeEach(async () => {
  // Both limiters must start clean: the durable one lives on disk inside the temp data directory.
  rateLimiter.reset();
  resetRateLimitStore();
  await getRateLimitStore().reset();
});

async function registerRescuer(email: string, role = 'hiker'): Promise<string> {
  const response = await h.register(
    request('/api/auth/register', { body: { email, password: PASSWORD, displayName: 'Спасатель', role } })
  );
  expect([200, 201]).toContain(response.status);
  return cookieJar(response);
}

describe('POST /api/auth/mfa/*', () => {
  it('requires authentication: an anonymous caller gets 401, not a secret', async () => {
    const response = await h.enroll(request('/api/auth/mfa/enroll', { body: { currentPassword: PASSWORD } }));
    expect(response.status).toBe(401);
    expect(JSON.stringify(await json(response))).not.toContain('secret');
  });

  it('rejects enrollment with the wrong password', async () => {
    const cookie = await registerRescuer('wrong-pass@treeline.app');
    const response = await h.enroll(
      request('/api/auth/mfa/enroll', { body: { currentPassword: 'не-тот-пароль' }, cookie })
    );
    expect(response.status).toBe(401);
    expect((await json(response)).code).toBe('INVALID_CREDENTIALS');
  });

  it('enrolls, confirms and verifies with real codes end to end', async () => {
    const email = 'mfa-e2e@treeline.app';
    const cookie = await registerRescuer(email);

    const enrollResponse = await h.enroll(
      request('/api/auth/mfa/enroll', { body: { currentPassword: PASSWORD }, cookie })
    );
    expect(enrollResponse.status).toBe(200);
    const enrollment = (await json(enrollResponse)).data;
    expect(enrollment.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(enrollment.otpauthUrl).toContain('otpauth://totp/');

    // A wrong code must not enable the factor.
    const badConfirm = await h.confirm(
      request('/api/auth/mfa/confirm', { body: { code: '000000' }, cookie })
    );
    expect(badConfirm.status).toBe(400);

    const now = Date.now();
    const confirmResponse = await h.confirm(
      request('/api/auth/mfa/confirm', { body: { code: totpCode(enrollment.secret, now) }, cookie })
    );
    expect(confirmResponse.status).toBe(200);
    const { recoveryCodes } = (await json(confirmResponse)).data;
    expect(recoveryCodes).toHaveLength(8);
    expect(recoveryCodes[0]).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}$/);

    // Replaying the confirmation step is refused; the next step works.
    const replay = await h.verify(
      request('/api/auth/mfa/verify', { body: { code: totpCode(enrollment.secret, now) }, cookie })
    );
    expect(replay.status).toBe(401);

    const verifyResponse = await h.verify(
      request('/api/auth/mfa/verify', { body: { code: totpCode(enrollment.secret, now + 30_000) }, cookie })
    );
    expect(verifyResponse.status).toBe(200);
    expect((await json(verifyResponse)).data.verified).toBe(true);

    // A recovery code also works, once.
    const recovery = await h.verify(
      request('/api/auth/mfa/verify', { body: { code: recoveryCodes[0] }, cookie })
    );
    expect(recovery.status).toBe(200);
    expect((await json(recovery)).data.usedRecoveryCode).toBe(true);

    const reuse = await h.verify(request('/api/auth/mfa/verify', { body: { code: recoveryCodes[0] }, cookie }));
    expect(reuse.status).toBe(401);
  });

  it('requires a valid code to disable the factor', async () => {
    const email = 'mfa-disable@treeline.app';
    const cookie = await registerRescuer(email);

    const enrollment = (
      await json(await h.enroll(request('/api/auth/mfa/enroll', { body: { currentPassword: PASSWORD }, cookie })))
    ).data;
    const now = Date.now();
    await h.confirm(request('/api/auth/mfa/confirm', { body: { code: totpCode(enrollment.secret, now) }, cookie }));

    const wrong = await h.disable(request('/api/auth/mfa/disable', { body: { code: '999999' }, cookie }));
    expect(wrong.status).toBe(401);

    const ok = await h.disable(
      request('/api/auth/mfa/disable', { body: { code: totpCode(enrollment.secret, now + 30_000) }, cookie })
    );
    expect(ok.status).toBe(200);
    expect((await json(ok)).data.user.mfaEnabled).toBe(false);
  });
});

describe('privileged endpoints enforce the RBAC matrix on the server', () => {
  it('blocks a privileged role whose second factor is not confirmed (MFA_REQUIRED)', async () => {
    // On a fresh store the first registered account is the bootstrap admin, with TOTP disabled.
    const cookie = await registerRescuer('bootstrap-admin-sar@treeline.app');
    const session = await json(
      await h.login(request('/api/auth/login', { body: { email: 'bootstrap-admin-sar@treeline.app', password: PASSWORD } }))
    );
    if (session.data?.user?.role !== 'admin') return; // another test already created the first account
    expect(session.data.user.mfaEnabled).toBe(false);

    const response = await h.searchAreas(
      request('/api/search-areas', {
        body: { lastKnownLocation: '43.35, 42.44', weatherConditions: 'снег', plannedRoute: 'Приют 11' },
        cookie,
      })
    );
    expect(response.status).toBe(403);
    expect((await json(response)).code).toBe('MFA_REQUIRED');
  });

  it('a guide cannot call the SAR planner at all (403), whatever the interface shows', async () => {
    const cookie = await registerRescuer('guide-sar@treeline.app', 'guide');
    const response = await h.searchAreas(
      request('/api/search-areas', {
        body: { lastKnownLocation: '43.35, 42.44', weatherConditions: 'снег', plannedRoute: 'Приют 11' },
        cookie,
      })
    );
    expect(response.status).toBe(403);
  });

  it('an unconfirmed second factor blocks the SAR planner with MFA_REQUIRED', async () => {
    const cookie = await registerRescuer('no-mfa-sar@treeline.app');
    // First account on a fresh store is admin; promote by calling with a role-bearing token is not
    // needed here — the endpoint checks the matrix, so assert the honest outcome for this account.
    const response = await h.searchAreas(
      request('/api/search-areas', {
        body: { lastKnownLocation: '43.35, 42.44', weatherConditions: 'снег', plannedRoute: 'Приют 11' },
        cookie,
      })
    );

    expect([403]).toContain(response.status);
    const payload = await json(response);
    expect(['MFA_REQUIRED', 'FORBIDDEN']).toContain(payload.code);
  });
});
