import { NextRequest } from 'next/server';
import { z } from 'zod';
import { enforceRateLimit } from '@/core/security/api-security';
import { getAuthService } from '@/infrastructure/auth/auth-runtime';
import { authenticateRequest } from '@/infrastructure/auth/request-authenticator';
import {
  authErrorResponse,
  clearedSessionResponse,
  jsonNoStore,
  readRefreshTokenCookie,
  requireSameSite,
} from '../_responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const LogoutSchema = z.object({ allDevices: z.boolean().optional() }).optional();

/**
 * POST /api/auth/logout — revokes the presented refresh token (or every session of the
 * account with `allDevices: true`) and clears both cookies.
 */
export async function POST(req: NextRequest) {
  const crossSite = requireSameSite(req);
  if (crossSite) return crossSite;

  const rateLimited = enforceRateLimit(req, { limit: 30, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  let payload: z.infer<typeof LogoutSchema> = {};
  try {
    const raw = await req.text();
    if (raw.trim().length > 0) {
      const parsed = LogoutSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        return jsonNoStore({ success: false, error: 'Некорректные данные', code: 'VALIDATION_ERROR' }, { status: 400 });
      }
      payload = parsed.data;
    }
  } catch {
    return jsonNoStore({ success: false, error: 'Неверный формат JSON', code: 'INVALID_JSON' }, { status: 400 });
  }

  const auth = await authenticateRequest(req);
  const userId = auth.authenticated ? auth.user.uid : undefined;

  try {
    await getAuthService().logout(readRefreshTokenCookie(req), {
      allDevices: payload?.allDevices === true,
      userId,
    });
  } catch (error) {
    // Logout must never fail loudly: cookies are cleared regardless.
    console.error('[auth] Ошибка при завершении сессии:', error);
    return clearedSessionResponse({ success: false, error: 'Сессия очищена локально', code: 'LOGOUT_PARTIAL' });
  }

  return clearedSessionResponse({ success: true, data: { loggedOut: true } });
}
