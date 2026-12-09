/**
 * @fileoverview Telemetry REST API Routes
 * Endpoints: POST /batch, GET /history
 */

import { Router } from 'express';
import { z } from 'zod';
import { TelemetryPointEntity } from '../../repositories/interfaces.js';
import { validateBody } from '../../middleware/validation.js';
import { BadRequestError } from '../../middleware/error-handler.js';
import { RouteContext, asyncHandler, sendOk } from './context.js';

const telemetryPointInputSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  altitude: z.number().optional(),
  accuracyM: z.number().optional(),
  speedMps: z.number().optional(),
  headingDeg: z.number().optional(),
  batteryLevel: z.number().int().min(0).max(100).optional(),
  transportType: z.enum(['INTERNET', 'MESH_LORA', 'OFFLINE_BUFFER', 'BLE_GATEWAY']).optional().default('INTERNET'),
  privacyMode: z.enum(['NORMAL', 'REDUCED', 'STEALTH', 'EMERGENCY']).optional().default('NORMAL'),
  isEmergency: z.boolean().optional().default(false),
  recordedAt: z.string().datetime().or(z.number()),
  meshNodeId: z.string().uuid().optional(),
  teamId: z.string().uuid().optional(),
  rawMetadata: z.record(z.any()).optional(),
});

const batchSchema = z.object({
  points: z.array(telemetryPointInputSchema),
});

function normalizeTelemetryPoint(
  point: z.infer<typeof telemetryPointInputSchema>,
  userId: string | null
): Omit<TelemetryPointEntity, 'id' | 'createdAt'> {
  let lat = point.latitude;
  let lon = point.longitude;
  let alt = point.altitude || null;
  let acc = point.accuracyM || null;

  if (point.privacyMode === 'STEALTH') {
    lat = 0;
    lon = 0;
    alt = null;
  } else if (point.privacyMode === 'REDUCED') {
    lat = Math.round(lat * 100) / 100;
    lon = Math.round(lon * 100) / 100;
    acc = 1000.0;
  }

  return {
    userId,
    meshNodeId: point.meshNodeId || null,
    teamId: point.teamId || null,
    hikerId: userId,
    latitude: lat,
    longitude: lon,
    altitude: alt,
    accuracyM: acc,
    speedMps: point.speedMps || null,
    headingDeg: point.headingDeg || null,
    batteryLevel: point.batteryLevel || null,
    transportType: point.transportType || 'INTERNET',
    privacyMode: point.privacyMode || 'NORMAL',
    isEmergency: !!point.isEmergency,
    rawMetadata: point.rawMetadata || {},
    recordedAt: new Date(point.recordedAt),
  };
}

export function registerTelemetryRoutes({ repos, authGuard }: RouteContext): Router {
  const router = Router();

  router.post('/batch', authGuard.optionalAuth, validateBody(batchSchema), asyncHandler(async (req, res) => {
    const { points } = req.body as z.infer<typeof batchSchema>;

    if (!points || points.length === 0) {
      throw new BadRequestError('Telemetry batch cannot be empty', 'BATCH_SIZE_OUT_OF_BOUNDS');
    }

    if (points.length > 500) {
      throw new BadRequestError('Telemetry batch exceeds maximum limit of 500 points', 'BATCH_SIZE_OUT_OF_BOUNDS');
    }

    const userId = req.user?.sub || null;
    const processedPoints = points.map(p => normalizeTelemetryPoint(p, userId));
    const { inserted, skipped } = await repos.telemetry.insertBatch(processedPoints);
    const latest = processedPoints[processedPoints.length - 1];

    return sendOk(res, {
      inserted,
      skipped,
      latestPoint: {
        latitude: latest.latitude,
        longitude: latest.longitude,
        recordedAt: latest.recordedAt,
      },
    });
  }));

  router.get('/history', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const { userId, teamId, startTime, endTime, limit } = req.query;

    if (!startTime || !endTime) {
      throw new BadRequestError('Both startTime and endTime are required query parameters', 'MISSING_PARAM');
    }

    const sDate = new Date(startTime as string);
    const eDate = new Date(endTime as string);

    if (isNaN(sDate.getTime()) || isNaN(eDate.getTime())) {
      throw new BadRequestError('Invalid date format for startTime or endTime', 'INVALID_PARAM');
    }

    const historyLimit = limit ? Math.min(2000, parseInt(limit as string, 10)) : 500;
    const points = await repos.telemetry.queryHistory({
      userId: userId as string,
      teamId: teamId as string,
      startTime: sDate,
      endTime: eDate,
      limit: historyLimit,
    });

    return sendOk(res, points);
  }));

  return router;
}
