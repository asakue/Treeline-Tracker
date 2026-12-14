import { NextRequest } from 'next/server';
import { z } from 'zod';
import { enforceDurableRateLimit } from '@/core/security/api-security';
import { getAuthService } from '@/infrastructure/auth/auth-runtime';
import { requireUser } from '@/infrastructure/auth/request-authenticator';
import { authErrorResponse, jsonNoStore, requireSameSite } from '../../_responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VerifySchema = z.object({
  code: z.string().min(6).max(16),
});

/**
 * POST /api/auth/mfa/verify — proves the second factor for the current session.
 *
 * Accepts a TOTP code or a one-time recovery code (which is consumed). A replayed TOTP code from an
 * already accepted step is rejected, so a captured code cannot be reused inside its window.
 */
export async function POST(req: NextRequest) {
  const crossSite = requireSameSite(req);
  if (crossSite) return crossSite;

  // Durable counter: a restart or a second worker must not reset the brake.
  const rateLimited = await enforceDurableRateLimit(req, { limit: 10, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  const guard = await requireUser(req);
  if ('response' in guard) return guard.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonNoStore({ success: false, error: 'Неверный формат JSON', code: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = VerifySchema.safeParse(body);
  if (!parsed.success) {
    return jsonNoStore(
      { success: false, error: 'Введите код из приложения или код восстановления', code: 'VALIDATION_ERROR' },
      { status: 400 }
    );
  }

  try {
    const result = await getAuthService().verifyMfa({ userId: guard.user.uid, code: parsed.data.code });
    return jsonNoStore({
      success: true,
      data: {
        verified: true,
        verifiedUntil: result.verifiedUntil,
        usedRecoveryCode: result.usedRecoveryCode,
      },
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
