/**
 * @fileoverview Session Cookie Transport
 *
 * Two cookies are used, both `HttpOnly` so no script (and therefore no XSS payload)
 * can read them:
 * - `treeline_access`  — signed access JWT, short lived, path `/`
 * - `treeline_refresh` — opaque rotating secret, path `/api/auth` (sent only to auth routes)
 *
 * `SameSite=Lax` keeps the cookies off cross-site POSTs while still allowing normal
 * same-origin navigations and fetches.
 */

import type { NextRequest, NextResponse } from 'next/server';

export const ACCESS_TOKEN_COOKIE = 'treeline_access';
export const REFRESH_TOKEN_COOKIE = 'treeline_refresh';
export const REFRESH_COOKIE_PATH = '/api/auth';

export interface SessionCookies {
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
}

function useSecureCookies(): boolean {
  const override = process.env.AUTH_COOKIE_SECURE;
  if (override === 'true') return true;
  if (override === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

function maxAgeSeconds(expiresAt: number, now: number = Date.now()): number {
  return Math.max(0, Math.floor((expiresAt - now) / 1000));
}

export function readCookie(req: NextRequest, name: string): string | null {
  const value = req.cookies.get(name)?.value;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function applySessionCookies(res: NextResponse, session: SessionCookies): void {
  const secure = useSecureCookies();

  res.cookies.set(ACCESS_TOKEN_COOKIE, session.accessToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeSeconds(session.accessTokenExpiresAt),
  });

  res.cookies.set(REFRESH_TOKEN_COOKIE, session.refreshToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: REFRESH_COOKIE_PATH,
    maxAge: maxAgeSeconds(session.refreshTokenExpiresAt),
  });
}

export function clearSessionCookies(res: NextResponse): void {
  const secure = useSecureCookies();
  res.cookies.set(ACCESS_TOKEN_COOKIE, '', { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: 0 });
  res.cookies.set(REFRESH_TOKEN_COOKIE, '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: REFRESH_COOKIE_PATH,
    maxAge: 0,
  });
}
