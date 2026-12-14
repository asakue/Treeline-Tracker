import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Contract tests for the browser session client: the UI state must come from the server
 * session, never from cached local storage, and no token may leak into web storage.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const SESSION_USER = {
  id: 'user-from-server',
  email: 'guide@treeline.app',
  displayName: 'Инструктор с сервера',
  role: 'guide',
  isAnonymous: false,
  isMfaVerified: false,
};

async function loadRbac() {
  const { Rbac } = await import('@/core/security/rbac-service');
  return Rbac;
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Session client / Rbac integration', () => {
  it('adopts the role from the verified server session, not from cached local storage', async () => {
    localStorage.setItem(
      'treeline_auth_session',
      JSON.stringify({ uid: 'stale', role: 'admin', displayName: 'Кэш', isAnonymous: false })
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/api/auth/session')
        ? jsonResponse({ success: true, data: { user: SESSION_USER } })
        : jsonResponse({ success: false, code: 'SESSION_INVALID' }, 401)
    );
    vi.stubGlobal('fetch', fetchMock);

    const Rbac = await loadRbac();
    const session = await Rbac.bootstrap();

    expect(session.uid).toBe('user-from-server');
    expect(session.role).toBe('guide');
    expect(session.displayName).toBe('Инструктор с сервера');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('opens a signed guest session when no server session exists', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/auth/session')) return jsonResponse({ success: false }, 401);
      if (url.endsWith('/api/auth/refresh')) return jsonResponse({ success: false }, 401);
      if (url.endsWith('/api/auth/guest')) {
        return jsonResponse(
          {
            success: true,
            data: {
              user: { ...SESSION_USER, id: 'anon-1', email: null, isAnonymous: true, role: 'hiker' },
              accessToken: 'guest.jwt.token',
              accessTokenExpiresAt: Date.now() + 900_000,
              refreshTokenExpiresAt: Date.now() + 86_400_000,
            },
          },
          201
        );
      }
      return jsonResponse({ success: false }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    const Rbac = await loadRbac();
    const session = await Rbac.bootstrap();

    expect(session.isAnonymous).toBe(true);
    expect(session.role).toBe('hiker');
    expect(session.uid).toBe('anon-1');
  });

  it('makes the first data request wait for the session instead of racing it to a 401', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/api/auth/session')) {
        return jsonResponse({ success: true, data: { user: SESSION_USER } }, 200);
      }
      if (url.endsWith('/api/groups')) {
        // A request that arrives without a verified session is exactly the bug this guards.
        return jsonResponse({ success: true, data: { items: [], total: 0 } }, 200);
      }
      return jsonResponse({ success: false }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { whenSessionReady } = await import('@/core/security/auth/session-client');
    await whenSessionReady();
    expect(calls[0]).toContain('/api/auth/session');

    // A second waiter reuses the same readiness result instead of opening a second session.
    await whenSessionReady();
    expect(calls.filter((url) => url.includes('/api/auth/session'))).toHaveLength(1);
  });

  it('re-establishes the session after logout, so the next user is not served a stale identity', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/auth/session')) {
        return jsonResponse({ success: true, data: { user: SESSION_USER } }, 200);
      }
      if (url.endsWith('/api/auth/logout')) return jsonResponse({ success: true, data: { loggedOut: true } }, 200);
      return jsonResponse({ success: false }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { whenSessionReady, signOut } = await import('@/core/security/auth/session-client');
    await whenSessionReady();
    await signOut();
    await whenSessionReady();

    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/auth/session'))).toHaveLength(2);
  });

  it('sends only a real bearer token — never identity headers', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/api/auth/login')
        ? jsonResponse({
            success: true,
            data: {
              user: SESSION_USER,
              accessToken: 'signed.jwt.token',
              accessTokenExpiresAt: Date.now() + 900_000,
              refreshTokenExpiresAt: Date.now() + 86_400_000,
            },
          })
        : jsonResponse({ success: false }, 400)
    );
    vi.stubGlobal('fetch', fetchMock);

    const Rbac = await loadRbac();
    expect(Rbac.getAuthHeaders()).toEqual({});

    await Rbac.signIn('guide@treeline.app', 'correct-horse');
    const headers = Rbac.getAuthHeaders();

    expect(headers).toEqual({ Authorization: 'Bearer signed.jwt.token' });
    expect(headers['x-user-role']).toBeUndefined();
    expect(headers['x-user-id']).toBeUndefined();
  });

  it('keeps session secrets out of web storage', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/api/auth/login')
        ? jsonResponse({
            success: true,
            data: {
              user: SESSION_USER,
              accessToken: 'signed.jwt.token',
              accessTokenExpiresAt: Date.now() + 900_000,
              refreshTokenExpiresAt: Date.now() + 86_400_000,
            },
          })
        : jsonResponse({ success: false }, 400)
    );
    vi.stubGlobal('fetch', fetchMock);

    const Rbac = await loadRbac();
    await Rbac.signIn('guide@treeline.app', 'correct-horse');

    expect(localStorage.getItem('treeline_access_token')).toBeNull();
    expect(localStorage.getItem('treeline_refresh_token')).toBeNull();
    const cached = localStorage.getItem('treeline_auth_session') ?? '';
    expect(cached).not.toContain('signed.jwt.token');
  });

  it('surfaces server errors with their user-facing message and code', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        { success: false, error: 'Неверный e-mail или пароль', code: 'INVALID_CREDENTIALS' },
        401
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const { SessionError } = await import('@/core/security/auth/session-client');
    const Rbac = await loadRbac();

    await expect(Rbac.signIn('guide@treeline.app', 'wrong')).rejects.toBeInstanceOf(SessionError);
    await expect(Rbac.signIn('guide@treeline.app', 'wrong')).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
      status: 401,
      message: 'Неверный e-mail или пароль',
    });
  });
});
