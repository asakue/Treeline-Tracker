import { NextRequest } from 'next/server';
import { enforceRateLimit } from '@/core/security/api-security';
import { authenticateRequest } from '@/infrastructure/auth/request-authenticator';
import { getAuthJournalSafe } from '@/infrastructure/account/account-runtime';
import { jsonNoStore } from '../../auth/_responses';
import type { AuditAction } from '@/core/security/audit/audit-journal';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED_ACTIONS = new Set<string>([
  'auth.register',
  'auth.login',
  'auth.login_failed',
  'auth.logout',
  'auth.guest',
  'auth.password_reset_requested',
  'auth.password_reset_completed',
  'mfa.enrollment_started',
  'mfa.enrollment_failed',
  'mfa.enabled',
  'mfa.verified',
  'mfa.verification_failed',
  'mfa.disabled',
  'account.exported',
  'account.deleted',
  'audit.read',
]);

/**
 * GET /api/admin/audit — reads the server-side security journal.
 *
 * Who may read it follows the same matrix as the interface (`canViewAuditLog`): guide, rescuer and
 * admin. For the two privileged roles a confirmed second factor is demanded as well, so a stolen
 * session cannot quietly read who has been deleting accounts.
 */
export async function GET(req: NextRequest) {
  const rateLimited = enforceRateLimit(req, { limit: 20, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  const auth = await authenticateRequest(req, {
    requiredRole: ['guide', 'rescuer', 'admin'],
    requireMfaFor: ['rescuer', 'admin'],
  });
  if (!auth.authenticated) return auth.response;

  const journal = getAuthJournalSafe();
  if (!journal) {
    return jsonNoStore(
      { success: false, error: 'Журнал аудита недоступен на этом узле', code: 'AUDIT_UNAVAILABLE' },
      { status: 503 }
    );
  }

  const params = req.nextUrl.searchParams;
  const limitRaw = Number.parseInt(params.get('limit') ?? '100', 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 100;
  const actionParam = params.get('action');
  const action = actionParam && ALLOWED_ACTIONS.has(actionParam) ? (actionParam as AuditAction) : undefined;
  const sinceRaw = Number.parseInt(params.get('since') ?? '', 10);
  const sinceMs = Number.isFinite(sinceRaw) ? sinceRaw : undefined;

  const events = await journal.list({ limit, action, sinceMs });
  return jsonNoStore({
    success: true,
    data: {
      events,
      count: events.length,
      limit,
      filters: { action: action ?? null, sinceMs: sinceMs ?? null },
    },
  });
}
