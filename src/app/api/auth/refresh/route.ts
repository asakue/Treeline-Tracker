import { NextRequest } from 'next/server';
import { enforceRateLimit } from '@/core/security/api-security';
import { getAuthService } from '@/infrastructure/auth/auth-runtime';
import {
  authErrorResponse,
  clearedSessionResponse,
  clientContext,
  jsonNoStore,
  readRefreshTokenCookie,
  requireSameSite,
  sessionResponse,
} from '../_responses';


export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/refresh — rotates the refresh token and mints a new access token.
 * Presenting an already-rotated token revokes the whole token family (replay detection).
 */
export async function POST(req: NextRequest) {
  const crossSite = requireSameSite(req);
  if (crossSite) return crossSite;

  const rateLimited = enforceRateLimit(req, { limit: 60, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  const refreshToken = readRefreshTokenCookie(req);
  if (!refreshToken) {
    return clearedSessionResponse(
      { success: false, error: 'Сессия не найдена, требуется повторный вход', code: 'SESSION_INVALID' },
      401
    );
  }

  try {
    const session = await getAuthService().refresh(refreshToken, clientContext(req));
    return sessionResponse(session);
  } catch (error) {
    // Any refresh failure invalidates the browser session: clear cookies and report why.
    const failure = authErrorResponse(error);
    const payload = await failure.json();
    return clearedSessionResponse(payload, failure.status);
  }
}

export async function GET() {
  return jsonNoStore({ success: false, error: 'Используйте POST', code: 'METHOD_NOT_ALLOWED' }, { status: 405 });
}
