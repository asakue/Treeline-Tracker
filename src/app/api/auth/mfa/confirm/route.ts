import { NextRequest } from 'next/server';
import { z } from 'zod';
import { enforceDurableRateLimit } from '@/core/security/api-security';
import { getAuthService } from '@/infrastructure/auth/auth-runtime';
import { requireUser } from '@/infrastructure/auth/request-authenticator';
import { authErrorResponse, jsonNoStore, requireSameSite } from '../../_responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ConfirmSchema = z.object({
  code: z.string().min(6).max(12),
});

/**
 * POST /api/auth/mfa/confirm — turns the pending secret into an active second factor.
 *
 * Verification happens against the server-held secret; the browser never decides that a code is
 * correct. The response carries the recovery codes, which are stored only as hashes.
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

  const parsed = ConfirmSchema.safeParse(body);
  if (!parsed.success) {
    return jsonNoStore(
      { success: false, error: 'Введите шестизначный код из приложения', code: 'VALIDATION_ERROR' },
      { status: 400 }
    );
  }

  try {
    const result = await getAuthService().confirmMfaEnrollment({
      userId: guard.user.uid,
      code: parsed.data.code,
    });
    return jsonNoStore({
      success: true,
      data: { recoveryCodes: result.recoveryCodes ?? [], mfaEnabled: true },
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
