import { NextRequest, NextResponse } from 'next/server';
import { enforceRateLimit, validateRequestBody, handleApiError } from '@/core/security/api-security';
import { authenticateRequest } from '@/infrastructure/auth/request-authenticator';
import { getServerDataStore } from '@/infrastructure/persistence/server-data-runtime';
import { RouteDifficultySchema } from '@/core/domain/schemas';
import { z } from 'zod';

const CreateRouteInputSchema = z.object({
  name: z.string().min(1, 'Название маршрута обязательно'),
  location: z.string().min(1, 'Локация маршрута обязательна'),
  difficulty: RouteDifficultySchema.optional().default('Средне'),
  distance: z.string().optional().default('0 км'),
  time: z.string().optional().default('1 ч'),
  type: z.string().optional().default('Пеший'),
  altitude: z.string().optional().default('0 м'),
  coordinates: z.string().optional().default('43.3550° с.ш., 42.4392° в.д.'),
  path: z.array(z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)])).optional().default([]),
  isCustom: z.boolean().optional(),
  isArchived: z.boolean().optional(),
});

const UpdateRouteInputSchema = z.object({
  id: z.string().min(1, 'ID маршрута обязателен'),
}).and(CreateRouteInputSchema.partial().extend({
  /** Version the caller last read — enforced as an optimistic concurrency precondition. */
  version: z.number().int().positive().optional(),
}));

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
    const { searchParams } = new URL(req.url);
    const includeArchived = searchParams.get('includeArchived') === 'true';
    const page = await getServerDataStore().listRoutes({ ...readPageQuery(req), includeArchived });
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
    const validation = await validateRequestBody(req, CreateRouteInputSchema);
    if (!validation.success) return validation.response;

    const created = await getServerDataStore().createRoute(validation.data);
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
    const validation = await validateRequestBody(req, UpdateRouteInputSchema);
    if (!validation.success) return validation.response;

    const { id, version, ...patch } = validation.data;
    const updated = await getServerDataStore().updateRoute(id, patch, version);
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
        { success: false, error: 'Route ID is required' },
        { status: 400 }
      );
    }
    const success = await getServerDataStore().deleteRoute(id.trim());
    return NextResponse.json({ success });
  } catch (error) {
    return handleApiError(error, 500);
  }
}
