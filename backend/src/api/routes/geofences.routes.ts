/**
 * @fileoverview Geofences REST API Routes
 * Endpoints: GET /, POST /, GET /:id, DELETE /:id, POST /:id/check
 */

import { Router } from 'express';
import { z } from 'zod';
import { GeofenceEntity } from '../../repositories/interfaces.js';
import { validateBody } from '../../middleware/validation.js';
import { NotFoundError, BadRequestError } from '../../middleware/error-handler.js';
import { haversineDistance, isPointInPolygon } from '../../utils/geo.js';
import { RouteContext, asyncHandler, sendOk } from './context.js';

const createGeofenceSchema = z.object({
  teamId: z.string().uuid(),
  name: z.string().min(1).max(100),
  fenceType: z.enum(['SAFETY_BUFFER', 'EXCLUSION_ZONE', 'HAZARD_ZONE', 'SEARCH_SECTOR', 'CAMP_PERIMETER']).optional().default('SAFETY_BUFFER'),
  shapeType: z.enum(['CIRCLE', 'POLYGON']),
  centerLatitude: z.number().min(-90).max(90).optional(),
  centerLongitude: z.number().min(-180).max(180).optional(),
  radiusMeters: z.number().positive().optional(),
  polygonCoordinates: z.array(z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)])).optional(),
  breachAction: z.enum(['LOG_ONLY', 'ALERT_USER', 'ALERT_TEAM', 'TRIGGER_SOS']).optional().default('ALERT_TEAM'),
}).refine(data => {
  if (data.shapeType === 'CIRCLE') {
    return typeof data.centerLatitude === 'number' &&
           typeof data.centerLongitude === 'number' &&
           typeof data.radiusMeters === 'number' && data.radiusMeters > 0;
  }
  if (data.shapeType === 'POLYGON') {
    return Array.isArray(data.polygonCoordinates) && data.polygonCoordinates.length >= 3;
  }
  return true;
}, {
  message: 'CIRCLE requires centerLatitude, centerLongitude, and positive radiusMeters. POLYGON requires at least 3 coordinates.',
});

const checkGeofenceSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

function evaluateGeofencePoint(fence: GeofenceEntity, latitude: number, longitude: number) {
  const isExclusion = fence.fenceType === 'EXCLUSION_ZONE' || fence.fenceType === 'HAZARD_ZONE';
  let isInside = false;
  let distanceToBoundaryMeters = 0;

  if (fence.shapeType === 'CIRCLE') {
    const center = { latitude: fence.centerLatitude!, longitude: fence.centerLongitude! };
    const distFromCenter = haversineDistance({ latitude, longitude }, center);
    const radius = fence.radiusMeters || 500;
    isInside = distFromCenter <= radius;
    distanceToBoundaryMeters = Math.round(Math.abs(distFromCenter - radius) * 10) / 10;
  } else if (fence.shapeType === 'POLYGON' && fence.polygonCoordinates) {
    isInside = isPointInPolygon([latitude, longitude], fence.polygonCoordinates);
    let minVertexDist = Infinity;
    for (const vertex of fence.polygonCoordinates) {
      const d = haversineDistance({ latitude, longitude }, { latitude: vertex[0], longitude: vertex[1] });
      if (d < minVertexDist) minVertexDist = d;
    }
    distanceToBoundaryMeters = Math.round(minVertexDist * 10) / 10;
  }

  let isBreached = false;
  let status: 'INSIDE' | 'WARNING' | 'BREACH' = 'INSIDE';
  let message = 'Координаты в пределах безопасного периметра';

  if (isExclusion) {
    if (isInside) {
      isBreached = true;
      status = 'BREACH';
      message = `Внимание! Нарушение периметра опасной зоны "${fence.name}"!`;
    } else if (distanceToBoundaryMeters < 50) {
      status = 'WARNING';
      message = `Предупреждение: приближение к опасной зоне "${fence.name}" (${distanceToBoundaryMeters} м)`;
    } else {
      status = 'INSIDE';
      message = 'Вне опасной зоны';
    }
  } else if (!isInside) {
    isBreached = true;
    status = 'BREACH';
    message = `Внимание! Выход за пределы безопасного периметра "${fence.name}" на ${distanceToBoundaryMeters} м!`;
  } else if (distanceToBoundaryMeters < 30) {
    status = 'WARNING';
    message = `Предупреждение: приближение к границе безопасной зоны "${fence.name}" (${distanceToBoundaryMeters} м)`;
  }

  return {
    geofenceId: fence.id,
    name: fence.name,
    fenceType: fence.fenceType,
    status,
    isBreached,
    distanceToBoundaryMeters,
    message,
  };
}

export function registerGeofencesRoutes({ repos, authGuard }: RouteContext): Router {
  const router = Router();

  router.get('/', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const { teamId, activeOnly } = req.query;
    if (!teamId) {
      throw new BadRequestError('Query parameter teamId is required', 'MISSING_PARAM');
    }

    const fences = await repos.geofences.list({
      teamId: teamId as string,
      activeOnly: activeOnly !== 'false',
    });
    return sendOk(res, fences);
  }));

  router.post(
    '/',
    authGuard.requireAuth,
    authGuard.requireRole(['guide', 'rescuer', 'admin']),
    validateBody(createGeofenceSchema),
    asyncHandler(async (req, res) => {
      const user = req.user!;
      const body = req.body;

      const fence = await repos.geofences.create({
        ...body,
        createdByUserId: user.sub,
        centerLatitude: body.centerLatitude || null,
        centerLongitude: body.centerLongitude || null,
        radiusMeters: body.radiusMeters || null,
        polygonCoordinates: body.polygonCoordinates || null,
        isActive: true,
      });
      return sendOk(res, fence, 201);
    })
  );

  router.get('/:id', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const fence = await repos.geofences.findById(req.params.id as string);
    if (!fence) {
      throw new NotFoundError('Geofence not found', 'GEOFENCE_NOT_FOUND');
    }
    return sendOk(res, fence);
  }));

  router.delete('/:id', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const deleted = await repos.geofences.delete(req.params.id as string);
    if (!deleted) {
      throw new NotFoundError('Geofence not found', 'GEOFENCE_NOT_FOUND');
    }
    return sendOk(res, { deleted: true });
  }));

  router.post('/:id/check', authGuard.requireAuth, validateBody(checkGeofenceSchema), asyncHandler(async (req, res) => {
    const fence = await repos.geofences.findById(req.params.id as string);
    if (!fence) {
      throw new NotFoundError('Geofence not found', 'GEOFENCE_NOT_FOUND');
    }

    const { latitude, longitude } = req.body;
    return sendOk(res, evaluateGeofencePoint(fence, latitude, longitude));
  }));

  return router;
}
