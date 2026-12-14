import { NextRequest } from 'next/server';
import { z } from 'zod';
import { enforceRateLimit } from '@/core/security/api-security';
import { getAuthService } from '@/infrastructure/auth/auth-runtime';
import { requireUser } from '@/infrastructure/auth/request-authenticator';
import { authErrorResponse, jsonNoStore, requireSameSite } from '../../_responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DisableSchema = z.object({
  code: z.string().min(6).max(16),
});

/**
 * POST /api/auth/mfa/disable — removes the second factor.
 *
 * A valid code (or recovery code) is mandatory: otherwise anyone holding a session could switch off
 * the protection that exists to stop exactly that.
 */
export async function POST(req: NextRequest) {
  const crossSite = requireSameSite(req);
  if (crossSite) return crossSite;

  const rateLimited = enforceRateLimit(req, { limit: 5, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  const guard = await requireUser(req);
  if ('response' in guard) return guard.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonNoStore({ success: false, error: 'Неверный формат JSON', code: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = DisableSchema.safeParse(body);
  if (!parsed.success) {
    return jsonNoStore(
      { success: false, error: 'Подтвердите действие кодом из приложения', code: 'VALIDATION_ERROR' },
      { status: 400 }
    );
  }

  try {
    const user = await getAuthService().disableMfa({ userId: guard.user.uid, code: parsed.data.code });
    return jsonNoStore({ success: true, data: { user } });
  } catch (error) {
    return authErrorResponse(error);
  }
}
