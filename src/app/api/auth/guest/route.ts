import { NextRequest } from 'next/server';
import { z } from 'zod';
import { enforceRateLimit } from '@/core/security/api-security';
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

const GuestSchema = z.object({
  displayName: z.string().max(80).optional(),
  role: z.enum(['hiker', 'guide']).optional(),
});

/**
 * POST /api/auth/guest — issues a signed session for an anonymous callsign.
 * Guests are real, verifiable identities (so server-side authorization applies), but they
 * have no password, cannot be logged into later and never hold `rescuer`/`admin` rights.
 */
export async function POST(req: NextRequest) {
  const crossSite = requireSameSite(req);
  if (crossSite) return crossSite;

  const rateLimited = enforceRateLimit(req, { limit: 30, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  let body: unknown = {};
  try {
    const raw = await req.text();
    if (raw.trim().length > 0) body = JSON.parse(raw);
  } catch {
    return jsonNoStore({ success: false, error: 'Неверный формат JSON', code: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = GuestSchema.safeParse(body ?? {});
  if (!parsed.success) {
    return jsonNoStore({ success: false, error: 'Некорректные данные гостя', code: 'VALIDATION_ERROR' }, { status: 400 });
  }

  try {
    const session = await getAuthService().createGuestSession(parsed.data, clientContext(req));
    return sessionResponse(session, 201);
  } catch (error) {
    return authErrorResponse(error);
  }
}
