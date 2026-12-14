import { NextRequest } from 'next/server';
import { z } from 'zod';
import { enforceDurableRateLimit } from '@/core/security/api-security';
import { getAuthService } from '@/infrastructure/auth/auth-runtime';
import {
  authErrorResponse,
  clientContext,
  jsonNoStore,
  requireSameSite,
  sessionResponse,
} from '../_responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const LoginSchema = z.object({
  email: z.string().min(3).max(254),
  password: z.string().min(1).max(200),
});

/**
 * POST /api/auth/login — password authentication (Argon2id) with lockout and
 * constant-time behaviour for unknown accounts.
 */
export async function POST(req: NextRequest) {
  const crossSite = requireSameSite(req);
  if (crossSite) return crossSite;

  // Durable counter: a restart or a second worker must not reset the brake.
  const rateLimited = await enforceDurableRateLimit(req, { limit: 10, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonNoStore({ success: false, error: 'Неверный формат JSON', code: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = LoginSchema.safeParse(body);
  if (!parsed.success) {
    return jsonNoStore(
      { success: false, error: 'Укажите корректные e-mail и пароль', code: 'VALIDATION_ERROR' },
      { status: 400 }
    );
  }

  try {
    const session = await getAuthService().login(parsed.data, clientContext(req));
    return sessionResponse(session);
  } catch (error) {
    return authErrorResponse(error);
  }
}
