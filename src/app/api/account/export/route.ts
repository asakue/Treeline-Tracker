import { NextRequest, NextResponse } from 'next/server';
import { enforceRateLimit } from '@/core/security/api-security';
import { requireUser } from '@/infrastructure/auth/request-authenticator';
import { getAuthJournalSafe, getServerDataStore, recordAccountEvent } from '@/infrastructure/account/account-runtime';
import { jsonNoStore } from '../../auth/_responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/account/export — everything the server holds about the caller, as a JSON file.
 *
 * A data-subject request must be answerable without database access: the response contains the
 * account record (without any hash), the profile, group memberships, the last position, the caller's
 * own SOS events and the audit entries that concern them.
 */
export async function GET(req: NextRequest) {
  const rateLimited = enforceRateLimit(req, { limit: 5, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  const guard = await requireUser(req);
  if ('response' in guard) return guard.response;
  const user = guard.user;

  if (user.isAnonymous) {
    return jsonNoStore(
      { success: false, error: 'Гостевому аккаунту экспортировать нечего: создайте учётную запись', code: 'GUEST_ACCOUNT' },
      { status: 400 }
    );
  }

  const store = getServerDataStore();
  const own = await store.collectUserData(user.uid);
  const journal = getAuthJournalSafe();
  const audit = journal ? await journal.list({ actorId: user.uid, limit: 500 }) : [];

  await recordAccountEvent({
    action: 'account.exported',
    outcome: 'success',
    actorId: user.uid,
    actorRole: user.role,
    anonymous: false,
    ipAddress: req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
  });

  const payload = {
    exportedAt: new Date().toISOString(),
    note: 'Полный набор данных, которые сервер хранит об этом аккаунте.',
    account: {
      id: user.uid,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      isAnonymous: user.isAnonymous,
      isMfaEnabled: user.isMfaVerified,
    },
    profile: own.profile,
    memberships: own.memberships,
    lastKnownLocation: own.location,
    emergencies: own.emergencies,
    auditEvents: audit,
  };

  const filename = `treeline-export-${new Date().toISOString().slice(0, 10)}.json`;
  return new NextResponse(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'no-store',
    },
  });
}
