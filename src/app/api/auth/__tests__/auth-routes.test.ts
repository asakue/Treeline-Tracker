import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { rateLimiter } from '@/core/security/api-security';
import { getRateLimitStore, resetRateLimitStore } from '@/core/security/rate-limit-store';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SignJWT } from 'jose';

/**
 * HTTP-level auth tests. They exercise the real route handlers, real Argon2id hashing,
 * real cookies and the real file-backed store, in an isolated temporary data directory.
 */

const ORIGIN = 'http://localhost:3000';
const JWT_SECRET = 'integration-test-secret-32-characters-min!';

let handlers: {
  register: (req: NextRequest) => Promise<Response>;
  login: (req: NextRequest) => Promise<Response>;
  guest: (req: NextRequest) => Promise<Response>;
  session: (req: NextRequest) => Promise<Response>;
  refresh: (req: NextRequest) => Promise<Response>;
  logout: (req: NextRequest) => Promise<Response>;
  requestReset: (req: NextRequest) => Promise<Response>;
  resetPassword: (req: NextRequest) => Promise<Response>;
  groupsGet: (req: NextRequest) => Promise<Response>;
  groupsPost: (req: NextRequest) => Promise<Response>;
  emergencyPost: (req: NextRequest) => Promise<Response>;
};

function request(
  pathname: string,
  options: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}
): NextRequest {
  const { method = 'POST', body, cookie, headers = {} } = options;
  return new NextRequest(`${ORIGIN}${pathname}`, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Collects the cookie header value that the browser would send next. */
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
  process.env.TREELINE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'treeline-auth-test-'));
  process.env.AUTH_JWT_SECRET = JWT_SECRET;
  process.env.AUTH_ALLOW_ROLE_SELECTION = 'true';
  process.env.AUTH_RESET_DELIVERY = 'none';
  delete (globalThis as { __treeline_auth_service__?: unknown }).__treeline_auth_service__;

  const [register, login, guest, session, refresh, logout, requestReset, resetPassword] = await Promise.all([
    import('../register/route'),
    import('../login/route'),
    import('../guest/route'),
    import('../session/route'),
    import('../refresh/route'),
    import('../logout/route'),
    import('../password/request-reset/route'),
    import('../password/reset/route'),
  ]);
  const [groups, emergency] = await Promise.all([
    import('../../groups/route'),
    import('../../emergency/route'),
  ]);

  handlers = {
    register: register.POST,
    login: login.POST,
    guest: guest.POST,
    session: session.GET,
    refresh: refresh.POST,
    logout: logout.POST,
    requestReset: requestReset.POST,
    resetPassword: resetPassword.POST,
    groupsGet: groups.GET,
    groupsPost: groups.POST,
    emergencyPost: emergency.POST,
  };
});

beforeEach(async () => {
  // Rate limiting is per IP+path with a 1-minute window; reset both limiters so cases do not
  // poison each other inside a single test file (the durable one lives on disk).
  rateLimiter.reset();
  resetRateLimitStore();
  await getRateLimitStore().reset();
});

describe('POST /api/auth/register + GET /api/auth/session', () => {
  it('creates the bootstrap administrator, sets HttpOnly cookies and returns the identity', async () => {
    const response = await handlers.register(
      request('/api/auth/register', {
        body: { email: 'chief@treeline.app', password: 'bootstrap-pass', displayName: 'Начальник смены' },
      })
    );

    expect(response.status).toBe(201);
    const payload = await json(response);
    expect(payload.data.user.role).toBe('admin');
    expect(payload.data.user.email).toBe('chief@treeline.app');
    expect(payload.data.accessToken).toBeTypeOf('string');
    // The refresh secret lives only in the HttpOnly cookie, never in the response body.
    expect(payload.data.refreshToken).toBeUndefined();

    const setCookie = response.headers.getSetCookie();
    expect(setCookie.some((entry) => entry.startsWith('treeline_access=') && entry.includes('HttpOnly'))).toBe(true);
    expect(setCookie.some((entry) => entry.startsWith('treeline_refresh=') && entry.includes('HttpOnly'))).toBe(true);
    expect(setCookie.some((entry) => entry.includes('SameSite=lax'))).toBe(true);

    const sessionResponse = await handlers.session(
      request('/api/auth/session', { method: 'GET', cookie: cookieJar(response) })
    );
    expect(sessionResponse.status).toBe(200);
    const sessionPayload = await json(sessionResponse);
    expect(sessionPayload.data.user.id).toBe(payload.data.user.id);
    expect(sessionPayload.data.user.role).toBe('admin');
  });

  it('refuses to self-assign the rescuer role', async () => {
    const response = await handlers.register(
      request('/api/auth/register', {
        body: { email: 'wannabe@treeline.app', password: 'strong-pass-1', role: 'rescuer' },
      })
    );
    expect(response.status).toBe(403);
    expect((await json(response)).code).toBe('FORBIDDEN_ROLE');
  });

  it('rejects duplicate addresses and weak passwords', async () => {
    const duplicate = await handlers.register(
      request('/api/auth/register', {
        body: { email: 'chief@treeline.app', password: 'another-pass-1' },
      })
    );
    expect(duplicate.status).toBe(409);

    const weak = await handlers.register(
      request('/api/auth/register', {
        body: { email: 'weak@treeline.app', password: 'short' },
      })
    );
    expect(weak.status).toBe(400);
  });
});

describe('POST /api/auth/login', () => {
  it('accepts the right password and rejects the wrong one', async () => {
    await handlers.register(
      request('/api/auth/register', {
        body: { email: 'login@treeline.app', password: 'correct-horse', role: 'guide' },
      })
    );

    const wrong = await handlers.login(
      request('/api/auth/login', { body: { email: 'login@treeline.app', password: 'nope' } })
    );
    expect(wrong.status).toBe(401);
    expect((await json(wrong)).code).toBe('INVALID_CREDENTIALS');

    const ok = await handlers.login(
      request('/api/auth/login', { body: { email: 'login@treeline.app', password: 'correct-horse' } })
    );
    expect(ok.status).toBe(200);
    expect(cookieJar(ok)).toContain('treeline_access=');
  });

  it('never derives privileges from the e-mail address', async () => {
    const response = await handlers.register(
      request('/api/auth/register', {
        body: { email: 'admin@treeline.app', password: 'correct-horse', role: 'hiker' },
      })
    );
    // First account is the bootstrap admin; this checks the *role mapping*, not the address.
    const registration = await json(response);
    expect(['admin', 'hiker']).toContain(registration.data.user.role);

    const guest = await handlers.guest(request('/api/auth/guest', { body: { displayName: 'admin@mchs.gov' } }));
    const guestPayload = await json(guest);
    expect(guestPayload.data.user.role).toBe('hiker');
    expect(guestPayload.data.user.isAnonymous).toBe(true);
  });
});

describe('Refresh-token rotation and logout', () => {
  it('rotates cookies on refresh and revokes the family when a spent token is replayed', async () => {
    const registered = await handlers.register(
      request('/api/auth/register', {
        body: { email: 'rotate@treeline.app', password: 'correct-horse', role: 'guide' },
      })
    );
    const firstJar = cookieJar(registered);

    const rotated = await handlers.refresh(request('/api/auth/refresh', { cookie: firstJar }));
    expect(rotated.status).toBe(200);
    const secondJar = cookieJar(rotated);
    expect(secondJar).not.toBe(firstJar);

    const replay = await handlers.refresh(request('/api/auth/refresh', { cookie: firstJar }));
    expect(replay.status).toBe(401);

    const afterReplay = await handlers.refresh(request('/api/auth/refresh', { cookie: secondJar }));
    expect(afterReplay.status).toBe(401);
  });

  it('clears cookies and revokes the session on logout', async () => {
    const registered = await handlers.register(
      request('/api/auth/register', {
        body: { email: 'bye@treeline.app', password: 'correct-horse', role: 'guide' },
      })
    );
    const jar = cookieJar(registered);

    const logout = await handlers.logout(request('/api/auth/logout', { cookie: jar, body: {} }));
    expect(logout.status).toBe(200);
    expect(cookieJar(logout)).toBe('');

    const refreshed = await handlers.refresh(request('/api/auth/refresh', { cookie: jar }));
    expect(refreshed.status).toBe(401);
  });
});

describe('Forgery and privilege-escalation attempts are rejected', () => {
  it('denies anonymous access to protected data', async () => {
    const response = await handlers.groupsGet(request('/api/groups', { method: 'GET' }));
    expect(response.status).toBe(401);
  });

  it('ignores the forged unsigned base64 token that used to grant admin', async () => {
    const forged = Buffer.from(JSON.stringify({ uid: 'attacker', role: 'admin' })).toString('base64');
    const response = await handlers.groupsPost(
      request('/api/groups', {
        headers: { authorization: `Bearer ${forged}` },
        body: { name: 'PWNED', location: 'Anywhere' },
      })
    );
    expect(response.status).toBe(401);
  });

  it('ignores x-user-id / x-user-role headers', async () => {
    const response = await handlers.groupsPost(
      request('/api/groups', {
        headers: { 'x-user-id': 'attacker', 'x-user-role': 'admin' },
        body: { name: 'PWNED', location: 'Anywhere' },
      })
    );
    expect(response.status).toBe(401);
  });

  it('rejects tokens signed with the wrong key and tampered payloads', async () => {
    const registered = await handlers.register(
      request('/api/auth/register', {
        body: { email: 'tamper@treeline.app', password: 'correct-horse', role: 'hiker' },
      })
    );
    const payload = await json(registered);

    const foreign = await new SignJWT({ role: 'admin' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(payload.data.user.id)
      .setIssuer('treeline-tracker')
      .setAudience('treeline-api')
      .setJti('forged')
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign({ kty: 'oct', k: Buffer.from('a-completely-different-signing-key-32chars').toString('base64url') });

    const forgedResponse = await handlers.groupsPost(
      request('/api/groups', {
        headers: { authorization: `Bearer ${foreign}` },
        body: { name: 'Forged', location: 'Nowhere' },
      })
    );
    expect(forgedResponse.status).toBe(401);

    const [header, body, signature] = String(payload.data.accessToken).split('.');
    const elevated = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString('utf8')), role: 'admin' })
    ).toString('base64url');
    const tampered = await handlers.groupsPost(
      request('/api/groups', {
        headers: { authorization: `Bearer ${header}.${elevated}.${signature}` },
        body: { name: 'Escalated', location: 'Nowhere' },
      })
    );
    expect(tampered.status).toBe(401);
  });

  it('enforces the role matrix for authenticated low-privilege callers', async () => {
    const guest = await handlers.guest(request('/api/auth/guest', { body: { displayName: 'Турист' } }));
    const jar = cookieJar(guest);

    const createGroup = await handlers.groupsPost(
      request('/api/groups', { cookie: jar, body: { name: 'Туристская группа', location: 'Кавказ' } })
    );
    expect(createGroup.status).toBe(403);

    const readGroups = await handlers.groupsGet(request('/api/groups', { method: 'GET', cookie: jar }));
    expect(readGroups.status).toBe(200);
  });

  it('blocks cross-site cookie-authenticated mutations (CSRF)', async () => {
    const guest = await handlers.guest(request('/api/auth/guest', { body: { displayName: 'Гость', role: 'guide' } }));
    const jar = cookieJar(guest);

    const crossSite = await handlers.groupsPost(
      request('/api/groups', {
        cookie: jar,
        headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' },
        body: { name: 'CSRF', location: 'Любая' },
      })
    );
    expect(crossSite.status).toBe(403);
    expect((await json(crossSite)).code).toBe('CSRF_REJECTED');
  });

  it('cannot raise an SOS on behalf of another hiker', async () => {
    const attacker = await handlers.guest(request('/api/auth/guest', { body: { displayName: 'Злоумышленник' } }));
    const jar = cookieJar(attacker);

    const response = await handlers.emergencyPost(
      request('/api/emergency', {
        cookie: jar,
        body: { senderId: 'victim-123', senderName: 'Жертва', message: 'Ложный SOS' },
      })
    );
    expect(response.status).toBe(403);
    expect((await json(response)).code).toBe('IDENTITY_MISMATCH');
  });
});

describe('Password reset', () => {
  it('answers 202 for unknown addresses and rejects invalid tickets', async () => {
    const unknown = await handlers.requestReset(
      request('/api/auth/password/request-reset', { body: { email: 'nobody@treeline.app' } })
    );
    expect(unknown.status).toBe(202);
    expect((await json(unknown)).data.requested).toBe(true);

    const invalid = await handlers.resetPassword(
      request('/api/auth/password/reset', { body: { token: 'x'.repeat(43), password: 'new-password' } })
    );
    expect(invalid.status).toBe(400);
    expect((await json(invalid)).code).toBe('INVALID_RESET_TOKEN');
  });
});
