import { NextRequest } from 'next/server';
import { z } from 'zod';
import { enforceRateLimit } from '@/core/security/api-security';
import { getAuthService } from '@/infrastructure/auth/auth-runtime';
import { authErrorResponse, jsonNoStore, requireSameSite } from '../../_responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ResetSchema = z.object({
  token: z.string().min(10).max(200),
  password: z.string().min(8).max(200),
});

/**
 * POST /api/auth/password/reset — consumes a single-use reset ticket, rehashes the password
 * and revokes every existing refresh token of the account.
 */
export async function POST(req: NextRequest) {
  const crossSite = requireSameSite(req);
  if (crossSite) return crossSite;

  const rateLimited = enforceRateLimit(req, { limit: 5, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonNoStore({ success: false, error: 'Неверный формат JSON', code: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = ResetSchema.safeParse(body);
  if (!parsed.success) {
    return jsonNoStore(
      { success: false, error: 'Проверьте токен и длину пароля (минимум 8 символов)', code: 'VALIDATION_ERROR' },
      { status: 400 }
    );
  }

  try {
    await getAuthService().resetPassword(parsed.data);
    return jsonNoStore({ success: true, data: { reset: true } });
  } catch (error) {
    return authErrorResponse(error);
  }
}
