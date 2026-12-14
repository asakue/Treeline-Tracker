import { NextRequest } from 'next/server';
import { z } from 'zod';
import { enforceRateLimit } from '@/core/security/api-security';
import { getAuthService } from '@/infrastructure/auth/auth-runtime';
import { requireUser } from '@/infrastructure/auth/request-authenticator';
import { authErrorResponse, jsonNoStore, requireSameSite } from '../../_responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EnrollmentSchema = z.object({
  currentPassword: z.string().min(1).max(200),
});

/**
 * POST /api/auth/mfa/enroll — starts TOTP enrollment for the signed-in account.
 *
 * The current password is required on purpose: a stolen browser session must not be able to attach
 * the attacker's authenticator and lock the real owner out of their own account.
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

  const parsed = EnrollmentSchema.safeParse(body);
  if (!parsed.success) {
    return jsonNoStore(
      { success: false, error: 'Укажите текущий пароль', code: 'VALIDATION_ERROR' },
      { status: 400 }
    );
  }

  try {
    const enrollment = await getAuthService().beginMfaEnrollment({
      userId: guard.user.uid,
      currentPassword: parsed.data.currentPassword,
    });
    return jsonNoStore({ success: true, data: enrollment });
  } catch (error) {
    return authErrorResponse(error);
  }
}
