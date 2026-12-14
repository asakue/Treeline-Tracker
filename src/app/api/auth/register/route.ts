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

const RegisterSchema = z.object({
  email: z.string().min(3).max(254),
  password: z.string().min(8).max(200),
  displayName: z.string().max(80).optional(),
  /** Only `hiker` / `guide` are self-assignable; `rescuer`/`admin` are provisioned server-side. */
  role: z.enum(['hiker', 'guide', 'rescuer', 'admin']).optional(),
});

/**
 * POST /api/auth/register — creates an account and immediately opens a session.
 * The very first account on an empty deployment becomes `admin` (bootstrap, configurable).
 */
export async function POST(req: NextRequest) {
  const crossSite = requireSameSite(req);
  if (crossSite) return crossSite;

  // Durable counter: a restart or a second worker must not reset the brake.
  const rateLimited = await enforceDurableRateLimit(req, { limit: 5, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonNoStore({ success: false, error: 'Неверный формат JSON', code: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = RegisterSchema.safeParse(body);
  if (!parsed.success) {
    const message = parsed.error.errors[0]?.message ?? 'Проверьте введённые данные';
    return jsonNoStore({ success: false, error: message, code: 'VALIDATION_ERROR' }, { status: 400 });
  }

  try {
    const session = await getAuthService().register(parsed.data, clientContext(req));
    return sessionResponse(session, 201);
  } catch (error) {
    return authErrorResponse(error);
  }
}
