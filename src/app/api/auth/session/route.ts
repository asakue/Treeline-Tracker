import { NextRequest } from 'next/server';
import { enforceRateLimit } from '@/core/security/api-security';
import { authenticateRequest } from '@/infrastructure/auth/request-authenticator';
import { jsonNoStore } from '../_responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/auth/session — returns the verified identity behind the current cookies.
 * 401 means "no valid session"; the client then either refreshes or starts a guest session.
 */
export async function GET(req: NextRequest) {
  const rateLimited = enforceRateLimit(req, { limit: 120, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  const auth = await authenticateRequest(req);
  if (!auth.authenticated) {
    return jsonNoStore(
      { success: false, error: 'Сессия отсутствует или истекла', code: 'SESSION_INVALID' },
      { status: 401 }
    );
  }

  return jsonNoStore({
    success: true,
    data: {
      user: {
        id: auth.user.uid,
        email: auth.user.email,
        displayName: auth.user.displayName ?? 'Турист',
        role: auth.user.role,
        isAnonymous: auth.user.isAnonymous,
        isMfaVerified: auth.user.isMfaVerified,
      },
    },
  });
}
