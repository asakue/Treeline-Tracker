import { NextRequest } from 'next/server';
import { z } from 'zod';
import { enforceRateLimit } from '@/core/security/api-security';
import { getAuthService } from '@/infrastructure/auth/auth-runtime';
import { authErrorResponse, jsonNoStore, requireSameSite } from '../../_responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const RequestResetSchema = z.object({ email: z.string().min(3).max(254) });

/**
 * POST /api/auth/password/request-reset — always answers 202 with a neutral message so the
 * endpoint cannot be used to enumerate accounts.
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

  const parsed = RequestResetSchema.safeParse(body);
  if (!parsed.success) {
    return jsonNoStore({ success: false, error: 'Укажите e-mail', code: 'VALIDATION_ERROR' }, { status: 400 });
  }

  try {
    await getAuthService().requestPasswordReset(parsed.data.email);
  } catch (error) {
    return authErrorResponse(error);
  }

  return jsonNoStore(
    {
      success: true,
      data: {
        requested: true,
        message: 'Если аккаунт с таким e-mail существует, инструкция по восстановлению отправлена.',
      },
    },
    { status: 202 }
  );
}
