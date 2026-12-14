/**
 * @fileoverview Shared plumbing for `/api/auth/*` route handlers.
 *
 * Keeps every auth route to a few lines: parse → call the auth service → set cookies → reply
 * with a stable JSON contract. All responses are `Cache-Control: no-store`.
 */

import { NextRequest, NextResponse } from 'next/server';
import { AuthError, type IssuedSession } from '@/core/security/auth/auth-service';
import {
  REFRESH_TOKEN_COOKIE,
  applySessionCookies,
  clearSessionCookies,
  readCookie,
} from '@/core/security/auth/cookies';

export interface ClientContext {
  userAgent: string | null;
  ipAddress: string | null;
}

export function clientContext(req: NextRequest): ClientContext {
  const forwarded = req.headers.get('x-forwarded-for');
  const candidate = forwarded?.split(',')[0]?.trim();
  const ip = candidate || req.headers.get('x-real-ip')?.trim() || null;
  return {
    userAgent: req.headers.get('user-agent'),
    ipAddress: ip && ip.length <= 60 ? ip : null,
  };
}

/**
 * Rejects cross-site POSTs to auth endpoints (login/register/logout CSRF).
 * Cookie-less API clients (no Origin, no Sec-Fetch-Site) are unaffected.
 */
export function isCrossSiteRequest(req: NextRequest): boolean {
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite) return !['same-origin', 'same-site', 'none'].includes(fetchSite.toLowerCase());

  const origin = req.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.nextUrl.host;
  } catch {
    return true;
  }
}

export function jsonNoStore<T>(payload: T, init?: ResponseInit): NextResponse {
  const response = NextResponse.json(payload, init);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export function authErrorResponse(error: unknown): NextResponse {
  if (error instanceof AuthError) {
    const response = NextResponse.json(
      { success: false, error: error.message, code: error.code },
      { status: error.status }
    );
    response.headers.set('Cache-Control', 'no-store');
    const retryAfter = (error as AuthError & { retryAfterSeconds?: number }).retryAfterSeconds;
    if (retryAfter) response.headers.set('Retry-After', String(retryAfter));
    return response;
  }

  console.error('[auth] Непредвиденная ошибка аутентификации:', error);
  return NextResponse.json(
    { success: false, error: 'Внутренняя ошибка сервиса аутентификации', code: 'AUTH_INTERNAL_ERROR' },
    { status: 500, headers: { 'Cache-Control': 'no-store' } }
  );
}

/**
 * Standard success payload: sets both HttpOnly cookies and returns the public session.
 * The refresh secret is never echoed in a response body.
 */
export function sessionResponse(session: IssuedSession, status = 200): NextResponse {
  const response = NextResponse.json(
    {
      success: true,
      data: {
        user: session.user,
        accessToken: session.accessToken,
        accessTokenExpiresAt: session.accessTokenExpiresAt,
        refreshTokenExpiresAt: session.refreshTokenExpiresAt,
      },
    },
    { status }
  );
  applySessionCookies(response, session);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export function readRefreshTokenCookie(req: NextRequest): string | null {
  return readCookie(req, REFRESH_TOKEN_COOKIE);
}

export function clearedSessionResponse(payload: unknown = { success: true }, status = 200): NextResponse {
  const response = NextResponse.json(payload, { status });
  clearSessionCookies(response);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export function requireSameSite(req: NextRequest): NextResponse | null {
  if (!isCrossSiteRequest(req)) return null;
  return NextResponse.json(
    { success: false, error: 'Запрос отклонён: межсайтовый запрос', code: 'CSRF_REJECTED' },
    { status: 403, headers: { 'Cache-Control': 'no-store' } }
  );
}
