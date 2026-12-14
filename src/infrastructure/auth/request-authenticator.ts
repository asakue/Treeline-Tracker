/**
 * @fileoverview Request Authenticator (server-side, fail-closed)
 *
 * Replaces the previous header/base64 trust model. A request is authenticated if and only if
 * it carries a **cryptographically verified** HS256 access token in one of two places:
 * 1. `Authorization: Bearer <jwt>` — for API clients and the standalone Express backend;
 * 2. the `HttpOnly` session cookie set by `/api/auth/*` — for the browser application.
 *
 * Explicitly removed (previously a full authentication bypass):
 * - trusting `x-user-id` / `x-user-role` headers
 * - decoding an unsigned base64 JSON "token"
 * - falling back to an authenticated role when verification fails
 *
 * Cookie-authenticated state-changing requests additionally pass a same-site check
 * (`Origin` / `Sec-Fetch-Site`) to block cross-site request forgery.
 */

import { NextRequest, NextResponse } from 'next/server';
import { ACCESS_TOKEN_COOKIE, readCookie } from '@/core/security/auth/cookies';
import { isUserRole } from '@/core/security/auth/tokens';
import type { UserRole } from '@/core/domain/types';
import { getAuthService } from './auth-runtime';

export type ValidRole = UserRole;

export interface AuthUser {
  uid: string;
  role: ValidRole;
  email: string | null;
  displayName?: string;
  isAnonymous: boolean;
  isMfaVerified: boolean;
  isAuthenticated: true;
  /** How the identity was proven — useful for audit logs and tests. */
  source: 'bearer' | 'cookie';
}

export type AuthResult =
  | { authenticated: true; user: AuthUser }
  | { authenticated: false; user: null; response: NextResponse };

export interface AuthenticateOptions {
  /** Roles allowed to proceed. Anything else yields 403. */
  requiredRole?: ValidRole[] | ValidRole;
  /**
   * Demand a confirmed second factor for this request (`MFA_REQUIRED` with 403 otherwise).
   * Used by the endpoints that touch the most sensitive data: SAR planning and role management.
   */
  requireMfa?: boolean;
  /**
   * Demand the second factor only for these roles, mirroring the matrix where `canViewAuditLog` is
   * MFA-gated for rescuer/admin but not for a guide.
   */
  requireMfaFor?: ValidRole[];
  /**
   * Permit an unauthenticated, unprivileged read-only placeholder identity.
   * The placeholder is always `hiker`, is never treated as authenticated and can never
   * satisfy `requiredRole`. Off by default: private SAR data must not leak.
   */
  allowAnonymous?: boolean;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SAME_SITE_VALUES = new Set(['same-origin', 'same-site', 'none']);

function unauthorized(message = 'Требуется аутентификация', code = 'UNAUTHORIZED'): NextResponse {
  return NextResponse.json(
    { success: false, error: message, code },
    { status: 401, headers: { 'Cache-Control': 'no-store' } }
  );
}

function forbidden(message: string, code = 'FORBIDDEN'): NextResponse {
  return NextResponse.json({ success: false, error: message, code }, { status: 403 });
}

/**
 * Blocks cross-site cookie-authenticated mutations (CSRF).
 * `Sec-Fetch-Site` is authoritative when present; otherwise `Origin` must match the host.
 */
function isCrossSiteCookieRequest(req: NextRequest): boolean {
  if (SAFE_METHODS.has(req.method)) return false;

  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite) return !SAME_SITE_VALUES.has(fetchSite.toLowerCase());

  const origin = req.headers.get('origin');
  if (!origin) return false; // same-origin fetches from older clients omit Origin

  try {
    return new URL(origin).host !== req.nextUrl.host;
  } catch {
    return true;
  }
}

function extractBearerToken(req: NextRequest): string | null {
  const header = req.headers.get('authorization');
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 && token.length <= 4096 ? token : null;
}

function roleList(requiredRole: AuthenticateOptions['requiredRole']): ValidRole[] | null {
  if (!requiredRole) return null;
  return Array.isArray(requiredRole) ? requiredRole : [requiredRole];
}

export async function authenticateRequest(
  req: NextRequest,
  options: AuthenticateOptions = {}
): Promise<AuthResult> {
  const bearerToken = extractBearerToken(req);
  const cookieToken = bearerToken ? null : readCookie(req, ACCESS_TOKEN_COOKIE);
  const token = bearerToken ?? cookieToken;

  if (!token) {
    if (options.allowAnonymous && roleList(options.requiredRole) === null) {
      return {
        authenticated: true,
        user: {
          uid: 'anonymous-hiker',
          role: 'hiker',
          email: null,
          displayName: 'Гость',
          isAnonymous: true,
          isMfaVerified: false,
          isAuthenticated: true,
          source: 'cookie',
        },
      };
    }
    return { authenticated: false, user: null, response: unauthorized() };
  }

  if (cookieToken && isCrossSiteCookieRequest(req)) {
    return {
      authenticated: false,
      user: null,
      response: forbidden('Запрос отклонён: межсайтовый запрос с cookie-сессией', 'CSRF_REJECTED'),
    };
  }

  let user;
  try {
    user = await getAuthService().resolveAccessToken(token);
  } catch (error) {
    console.error('[auth] Не удалось проверить сессию:', (error as Error).message);
    return {
      authenticated: false,
      user: null,
      response: NextResponse.json(
        { success: false, error: 'Сервис аутентификации недоступен', code: 'AUTH_UNAVAILABLE' },
        { status: 503 }
      ),
    };
  }

  if (!user || !isUserRole(user.role)) {
    return { authenticated: false, user: null, response: unauthorized('Сессия недействительна или истекла', 'SESSION_INVALID') };
  }

  const authenticatedUser: AuthUser = {
    uid: user.id,
    role: user.role,
    email: user.email,
    displayName: user.displayName,
    isAnonymous: user.isAnonymous,
    isMfaVerified: user.isMfaVerified,
    isAuthenticated: true,
    source: bearerToken ? 'bearer' : 'cookie',
  };

  const required = roleList(options.requiredRole);
  if (required && (!authenticatedUser.isAuthenticated || !required.includes(authenticatedUser.role))) {
    return {
      authenticated: false,
      user: null,
      response: forbidden(`Недостаточно прав доступа для роли "${authenticatedUser.role}"`),
    };
  }

  const mfaRequired =
    options.requireMfa === true ||
    (Array.isArray(options.requireMfaFor) && options.requireMfaFor.includes(authenticatedUser.role));

  if (mfaRequired && !authenticatedUser.isMfaVerified) {
    return {
      authenticated: false,
      user: null,
      response: NextResponse.json(
        {
          success: false,
          error: 'Для этого действия требуется подтверждённый второй фактор',
          code: 'MFA_REQUIRED',
        },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      ),
    };
  }

  return { authenticated: true, user: authenticatedUser };
}

/** Convenience guard: resolves the caller or returns the 401/403 response to send back. */
export async function requireUser(
  req: NextRequest,
  options: AuthenticateOptions = {}
): Promise<{ user: AuthUser } | { response: NextResponse }> {
  const result = await authenticateRequest(req, options);
  if (!result.authenticated) return { response: result.response };
  return { user: result.user };
}
