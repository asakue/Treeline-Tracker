import { NextRequest } from 'next/server';
import { z } from 'zod';
import { enforceDurableRateLimit } from '@/core/security/api-security';
import { getAuthService } from '@/infrastructure/auth/auth-runtime';
import { requireUser } from '@/infrastructure/auth/request-authenticator';
import { getServerDataStore, recordAccountEvent } from '@/infrastructure/account/account-runtime';
import { authErrorResponse, clearedSessionResponse, jsonNoStore, requireSameSite } from '../auth/_responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DeleteSchema = z.object({
  password: z.string().min(1).max(200),
  code: z.string().min(6).max(16).optional(),
  confirm: z.literal(true),
});

/**
 * DELETE /api/account — deletes the signed-in account.
 *
 * Three gates, because erasing an account is irreversible: the password (the person, not just the
 * browser), the second factor when it is enabled, and an explicit `confirm: true` in the body so a
 * stray retry cannot destroy data. Shared expedition data is left intact — only this person's own
 * traces are removed.
 */
export async function DELETE(req: NextRequest) {
  const crossSite = requireSameSite(req);
  if (crossSite) return crossSite;

  const rateLimited = await enforceDurableRateLimit(req, { limit: 5, windowMs: 60 * 1000 });
  if (rateLimited) return rateLimited;

  const guard = await requireUser(req);
  if ('response' in guard) return guard.response;
  const user = guard.user;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonNoStore({ success: false, error: 'Неверный формат JSON', code: 'INVALID_JSON' }, { status: 400 });
  }

  const parsed = DeleteSchema.safeParse(body);
  if (!parsed.success) {
    return jsonNoStore(
      {
        success: false,
        error: 'Подтвердите удаление: нужен пароль и явное подтверждение',
        code: 'VALIDATION_ERROR',
      },
      { status: 400 }
    );
  }

  try {
    const { email } = await getAuthService().deleteAccount({
      userId: user.uid,
      password: parsed.data.password,
      code: parsed.data.code,
    });

    // Personal traces in shared data: profile, memberships, last position.
    let traces: { profileRemoved: boolean; membershipsRemoved: number; locationRemoved: boolean } | null = null;
    try {
      traces = await getServerDataStore().purgeUserTraces(user.uid);
    } catch (error) {
      console.error('[account] Не удалось очистить следы аккаунта:', error);
    }

    await recordAccountEvent({
      action: 'account.deleted',
      outcome: 'success',
      actorId: user.uid,
      actorRole: user.role,
      anonymous: false,
      ipAddress: req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
      detail: {
        membershipsRemoved: traces?.membershipsRemoved ?? 0,
        profileRemoved: traces?.profileRemoved ?? false,
        hadEmail: Boolean(email),
      },
    });

    return clearedSessionResponse({
      success: true,
      data: { deleted: true, traces },
    });
  } catch (error) {
    return authErrorResponse(error);
  }
}
