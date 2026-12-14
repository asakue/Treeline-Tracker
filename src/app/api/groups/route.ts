import { NextRequest, NextResponse } from 'next/server';
import { enforceRateLimit, validateRequestBody, handleApiError } from '@/core/security/api-security';
import { authenticateRequest } from '@/infrastructure/auth/request-authenticator';
import { getServerDataStore } from '@/infrastructure/persistence/server-data-runtime';
import { RouteDifficultySchema, MemberSchema } from '@/core/domain/schemas';
import type { Member } from '@/core/domain/types';
import { z } from 'zod';

const CreateGroupInputSchema = z.object({
  name: z.string().min(1, 'Название группы обязательно'),
  location: z.string().min(1, 'Локация обязательна'),
  description: z.string().optional(),
  distance: z.string().optional().default('0 км'),
  difficulty: RouteDifficultySchema.optional().default('Средне'),
  hikers: z.array(MemberSchema).optional().default([]),
  routeId: z.string().optional(),
  sharedKeyId: z.string().optional(),
  adminId: z.string().optional(),
  startDate: z.string().optional(),
  leaderName: z.string().optional(),
  safeRadiusMeters: z.number().positive().optional().default(500),
});

const UpdateGroupInputSchema = z.object({
  id: z.string().min(1, 'ID группы обязателен для обновления'),
}).and(CreateGroupInputSchema.partial().extend({
  /** Version the caller last read — enforced as an optimistic concurrency precondition. */
  version: z.number().int().positive().optional(),
}));

/**
 * Wire shape of a group member: every field the API accepts, with the defaults the schema
 * applies treated as optional so request payloads and parsed payloads are both assignable.
 */
type HikerPayload = Omit<Member, 'lastUpdateTimestamp' | 'lastLocation'> & {
  lastUpdateTimestamp?: number;
  lastLocation?: Partial<Member['lastLocation']> & {
    hikerId: string;
    timestamp: number;
    latitude: number;
    longitude: number;
  };
};

/**
 * Fills the domain invariants the wire schema leaves optional, so members can be persisted
 * without an unchecked cast (`Member.lastLocation` requires a concrete privacy mode).
 */
function normalizeHikers(hikers: HikerPayload[] | undefined): Member[] {
  return (hikers ?? []).map((hiker) => ({
    ...hiker,
    lastUpdateTimestamp: hiker.lastUpdateTimestamp ?? Date.now(),
    lastLocation: hiker.lastLocation
      ? { ...hiker.lastLocation, privacyMode: hiker.lastLocation.privacyMode ?? 'NORMAL' }
      : undefined,
  }));
}

/** Parses `limit`/`offset` without trusting arbitrary client values. */
function readPageQuery(req: NextRequest): { limit?: number; offset?: number } {
  const { searchParams } = new URL(req.url);
  const rawLimit = searchParams.get('limit');
  const rawOffset = searchParams.get('offset');
  const limit = rawLimit === null ? undefined : Number.parseInt(rawLimit, 10);
  const offset = rawOffset === null ? undefined : Number.parseInt(rawOffset, 10);
  return {
    limit: Number.isFinite(limit) ? limit : undefined,
    offset: Number.isFinite(offset) ? offset : undefined,
  };
}

export async function GET(req: NextRequest) {
  const rateLimitResponse = enforceRateLimit(req, { limit: 120, windowMs: 60 * 1000 });
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await authenticateRequest(req);
  if (!auth.authenticated) return auth.response;

  try {
    const page = await getServerDataStore().listGroups(readPageQuery(req));
    return NextResponse.json({
      success: true,
      data: page.items,
      meta: { total: page.total, limit: page.limit, offset: page.offset, hasMore: page.hasMore },
    });
  } catch (error) {
    return handleApiError(error, 500);
  }
}

export async function POST(req: NextRequest) {
  const rateLimitResponse = enforceRateLimit(req, { limit: 60, windowMs: 60 * 1000 });
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await authenticateRequest(req, {
    requiredRole: ['guide', 'rescuer', 'admin'],
  });
  if (!auth.authenticated) return auth.response;

  try {
    const validation = await validateRequestBody(req, CreateGroupInputSchema);
    if (!validation.success) return validation.response;

    const created = await getServerDataStore().createGroup({
      ...validation.data,
      hikers: normalizeHikers(validation.data.hikers),
      adminId: validation.data.adminId || auth.user.uid,
    });
    return NextResponse.json({ success: true, data: created }, { status: 201 });
  } catch (error) {
    return handleApiError(error, 400);
  }
}

export async function PUT(req: NextRequest) {
  const rateLimitResponse = enforceRateLimit(req, { limit: 90, windowMs: 60 * 1000 });
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await authenticateRequest(req, {
    requiredRole: ['guide', 'rescuer', 'admin'],
  });
  if (!auth.authenticated) return auth.response;

  try {
    const validation = await validateRequestBody(req, UpdateGroupInputSchema);
    if (!validation.success) return validation.response;

    const store = getServerDataStore();
    const { id, version, adminId: _ignoredAdminId, hikers, ...patch } = validation.data;

    const existing = await store.getGroup(id);
    if (
      existing &&
      existing.adminId &&
      existing.adminId !== auth.user.uid &&
      auth.user.role !== 'admin' &&
      auth.user.role !== 'rescuer'
    ) {
      return NextResponse.json(
        { success: false, error: 'Запрещено редактировать чужую группу', code: 'FORBIDDEN' },
        { status: 403 }
      );
    }

    const updated = await store.updateGroup(
      id,
      { ...patch, ...(hikers ? { hikers: normalizeHikers(hikers) } : {}) },
      version
    );
    return NextResponse.json({ success: true, data: updated });
  } catch (error) {
    return handleApiError(error, 400);
  }
}

export async function DELETE(req: NextRequest) {
  const rateLimitResponse = enforceRateLimit(req, { limit: 60, windowMs: 60 * 1000 });
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await authenticateRequest(req, {
    requiredRole: ['guide', 'rescuer', 'admin'],
  });
  if (!auth.authenticated) return auth.response;

  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    if (!id || id.trim().length === 0) {
      return NextResponse.json(
        { success: false, error: 'Group ID is required' },
        { status: 400 }
      );
    }

    const store = getServerDataStore();
    const existing = await store.getGroup(id.trim());
    if (
      existing &&
      existing.adminId &&
      existing.adminId !== auth.user.uid &&
      auth.user.role !== 'admin'
    ) {
      return NextResponse.json(
        { success: false, error: 'Запрещено удалять чужую группу', code: 'FORBIDDEN' },
        { status: 403 }
      );
    }

    const success = await store.deleteGroup(id.trim());
    return NextResponse.json({ success });
  } catch (error) {
    return handleApiError(error, 500);
  }
}
