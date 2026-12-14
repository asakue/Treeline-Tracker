/**
 * @fileoverview Browser Session Client
 *
 * Thin transport for `/api/auth/*`. The authoritative session lives in `HttpOnly` cookies,
 * so JavaScript cannot read or forge it. Only the short-lived access token is kept in memory
 * (it is needed as an `Authorization` header when the standalone Express backend is used).
 *
 * Never persists the refresh secret anywhere: it exists solely inside the HttpOnly cookie.
 */

import type { UserRole } from '@/core/domain/types';

export interface ServerSessionUser {
  id: string;
  email: string | null;
  displayName: string;
  role: UserRole;
  isAnonymous: boolean;
  isMfaVerified: boolean;
  /** TOTP is enrolled for this account (the code is still required per session). */
  mfaEnabled?: boolean;
}

export interface MfaEnrollmentResponse {
  secret: string;
  otpauthUrl: string;
  recoveryCodes?: string[];
}

export interface MfaVerifyResponse {
  verified: true;
  verifiedUntil: number;
  usedRecoveryCode: boolean;
}

export interface ServerSession {
  user: ServerSessionUser;
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshTokenExpiresAt: number;
}

export type SessionErrorCode =
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_LOCKED'
  | 'ACCOUNT_DISABLED'
  | 'EMAIL_TAKEN'
  | 'FORBIDDEN_ROLE'
  | 'VALIDATION_ERROR'
  | 'SESSION_INVALID'
  | 'CSRF_REJECTED'
  | 'RATE_LIMIT_EXCEEDED'
  | 'AUTH_UNAVAILABLE'
  | 'NETWORK_ERROR'
  | 'AUTH_INTERNAL_ERROR';

export class SessionError extends Error {
  readonly code: SessionErrorCode;
  readonly status: number;

  constructor(code: SessionErrorCode, message: string, status = 400) {
    super(message);
    this.name = 'SessionError';
    this.code = code;
    this.status = status;
  }
}

const AUTH_BASE = '/api/auth';
/** Refresh slightly before expiry to avoid a failed request in flight. */
const REFRESH_SKEW_MS = 60 * 1000;

let accessToken: string | null = null;
let accessTokenExpiresAt = 0;
let inFlightRefresh: Promise<ServerSession | null> | null = null;

function rememberAccessToken(payload: ServerSession | null): void {
  if (!payload) {
    accessToken = null;
    accessTokenExpiresAt = 0;
    return;
  }
  accessToken = payload.accessToken;
  accessTokenExpiresAt = payload.accessTokenExpiresAt;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function hasFreshAccessToken(): boolean {
  return accessToken !== null && accessTokenExpiresAt - REFRESH_SKEW_MS > Date.now();
}

interface ApiEnvelope<T> {
  success?: boolean;
  data?: T;
  error?: string;
  code?: SessionErrorCode;
}

async function authRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${AUTH_BASE}${path}`, {
      ...init,
      method: init.method ?? 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers as Record<string, string> | undefined),
      },
      cache: 'no-store',
    });
  } catch {
    throw new SessionError('NETWORK_ERROR', 'Нет связи с сервером. Проверьте подключение.');
  }

  let payload: ApiEnvelope<T> = {};
  try {
    payload = (await response.json()) as ApiEnvelope<T>;
  } catch {
    payload = {};
  }

  if (!response.ok) {
    const code = payload.code ?? (response.status === 429 ? 'RATE_LIMIT_EXCEEDED' : 'AUTH_INTERNAL_ERROR');
    throw new SessionError(code, payload.error ?? 'Не удалось выполнить запрос аутентификации', response.status);
  }

  if (payload.data === undefined) {
    throw new SessionError('AUTH_INTERNAL_ERROR', 'Некорректный ответ сервера аутентификации');
  }

  return payload.data;
}

export async function signInWithPassword(email: string, password: string): Promise<ServerSession> {
  const session = await authRequest<ServerSession>('/login', {
    body: JSON.stringify({ email, password }),
  });
  rememberAccessToken(session);
  return session;
}

export async function signUpWithPassword(input: {
  email: string;
  password: string;
  displayName?: string;
  role?: UserRole;
}): Promise<ServerSession> {
  const session = await authRequest<ServerSession>('/register', { body: JSON.stringify(input) });
  rememberAccessToken(session);
  return session;
}

export async function startGuestSession(input?: {
  displayName?: string;
  role?: UserRole;
}): Promise<ServerSession> {
  const session = await authRequest<ServerSession>('/guest', {
    body: JSON.stringify(input ?? {}),
  });
  rememberAccessToken(session);
  return session;
}

/** Rotates the refresh token. Concurrent callers share a single in-flight request. */
export async function refreshSession(): Promise<ServerSession | null> {
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = (async () => {
    try {
      const session = await authRequest<ServerSession>('/refresh', {});
      rememberAccessToken(session);
      return session;
    } catch {
      rememberAccessToken(null);
      return null;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

let readinessPromise: Promise<ServerSession | null> | null = null;

/**
 * One-shot session establishment: restore from cookies, otherwise open a signed guest session.
 * Concurrent callers (app bootstrap, repositories, transports) share the same promise, so no
 * request races the cookie creation on a cold page load.
 */
export function ensureSession(): Promise<ServerSession | null> {
  if (!readinessPromise) {
    readinessPromise = (async () => {
      const restored = await restoreSession();
      if (restored) return restored;
      try {
        return await startGuestSession({ displayName: 'Гость (Турист)' });
      } catch {
        return null;
      }
    })();
  }
  return readinessPromise;
}

/**
 * Waits until the first session establishment attempt has finished (never rejects).
 *
 * A cold page load has no session yet, so the first data request used to fire before the cookie
 * session existed and came back as `401` (the UI then showed fallback data and refetched). Starting
 * the readiness attempt here makes the ordering deterministic: whoever asks first, the request waits
 * for the verified session instead of racing it.
 */
export function whenSessionReady(): Promise<unknown> {
  if (!readinessPromise && typeof window !== 'undefined') {
    return ensureSession().catch(() => null);
  }
  return readinessPromise ? readinessPromise.catch(() => null) : Promise.resolve(null);
}

/** Drops the cached readiness result so the next request re-establishes the session (logout). */
export function resetSessionReadiness(): void {
  readinessPromise = null;
}

/** Reads the current identity from the server, refreshing once if the access token expired. */
export async function restoreSession(): Promise<ServerSession | null> {
  try {
    const data = await authRequest<{ user: ServerSessionUser }>('/session', { method: 'GET' });
    return {
      user: data.user,
      accessToken: accessToken ?? '',
      accessTokenExpiresAt,
      refreshTokenExpiresAt: 0,
    };
  } catch {
    return refreshSession();
  }
}

export async function signOut(allDevices = false): Promise<void> {
  try {
    await authRequest<{ loggedOut: boolean }>('/logout', {
      body: JSON.stringify({ allDevices }),
    });
  } catch {
    // Cookies may already be gone; local state is cleared by the caller regardless.
  } finally {
    rememberAccessToken(null);
    readinessPromise = null;
  }
}

export async function requestPasswordReset(email: string): Promise<void> {
  await authRequest<{ requested: boolean }>('/password/request-reset', {
    body: JSON.stringify({ email }),
  });
}

export async function confirmPasswordReset(token: string, password: string): Promise<void> {
  await authRequest<{ reset: boolean }>('/password/reset', {
    body: JSON.stringify({ token, password }),
  });
}

/**
 * Authorization header for the standalone Express backend (cross-origin, cookie-less).
 * Same-origin Next.js routes authenticate through cookies and need no header at all.
 */
export function getAuthorizationHeader(): Record<string, string> {
  return accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
}

/**
 * Starts TOTP enrollment. The server asks for the current password so a stolen session alone cannot
 * attach an attacker's authenticator to the account.
 */
export async function beginMfaEnrollment(currentPassword: string): Promise<MfaEnrollmentResponse> {
  return authRequest<MfaEnrollmentResponse>('/mfa/enroll', {
    method: 'POST',
    body: JSON.stringify({ currentPassword }),
  });
}

/** Confirms the first code; the response is the only time the recovery codes are readable. */
export async function confirmMfaEnrollment(code: string): Promise<{ recoveryCodes: string[] }> {
  const data = await authRequest<{ recoveryCodes: string[]; mfaEnabled: boolean }>('/mfa/confirm', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
  return { recoveryCodes: data.recoveryCodes ?? [] };
}

/** Verifies a TOTP or recovery code on the server and returns when the confirmation expires. */
export async function verifyMfaCode(code: string): Promise<MfaVerifyResponse> {
  return authRequest<MfaVerifyResponse>('/mfa/verify', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

/** Turns the second factor off; a valid code is mandatory. */
export async function disableMfaCode(code: string): Promise<void> {
  await authRequest<unknown>('/mfa/disable', { method: 'POST', body: JSON.stringify({ code }) });
}
