/**
 * @fileoverview Emergency SOS REST API Routes
 * Endpoints: POST /sos, GET /active, GET /sos, POST /:id/acknowledge, POST /:id/resolve
 */

import { Router } from 'express';
import { z } from 'zod';
import { canResolveEmergency } from '../../auth/rbac.js';
import { validateBody } from '../../middleware/validation.js';
import { NotFoundError, ForbiddenError } from '../../middleware/error-handler.js';
import { RouteContext, asyncHandler, sendOk } from './context.js';

const triggerSosSchema = z.object({
  type: z.string().optional().default('SOS_SIGNAL'),
  location: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    altitude: z.number().optional(),
    accuracy: z.number().optional(),
  }),
  details: z.string().optional().default('Сигнал бедствия SOS'),
  message: z.string().optional(),
  batteryLevel: z.number().int().min(0).max(100).optional(),
  teamId: z.string().uuid().optional(),
  isEmergency: z.boolean().optional().default(true),
});

const resolveSosSchema = z.object({
  notes: z.string().optional(),
});

export function registerEmergencyRoutes({ repos, authGuard }: RouteContext): Router {
  const router = Router();

  router.post('/sos', authGuard.optionalAuth, validateBody(triggerSosSchema), asyncHandler(async (req, res) => {
    const user = req.user;
    const body = req.body;

    const emergency = await repos.emergencies.create({
      senderId: user?.sub || 'anonymous-hiker',
      senderName: user?.displayName || 'Анонимный турист',
      teamId: body.teamId || null,
      type: body.type || 'SOS_SIGNAL',
      message: body.message || body.details || 'Сигнал бедствия SOS',
      status: 'ACTIVE',
      latitude: body.location.latitude,
      longitude: body.location.longitude,
      altitude: body.location.altitude || null,
      accuracy: body.location.accuracy || null,
      batteryLevel: body.batteryLevel || null,
      resolvedBy: null,
      resolvedAt: null,
      notes: null,
    });

    return sendOk(res, {
      emergencyId: emergency.id,
      status: emergency.status,
      type: emergency.type,
      senderId: emergency.senderId,
      senderName: emergency.senderName,
      location: {
        latitude: emergency.latitude,
        longitude: emergency.longitude,
        altitude: emergency.altitude,
      },
      timestamp: emergency.createdAt.getTime(),
      broadcasted: true,
    }, 201);
  }));

  const listActiveHandler = asyncHandler(async (req, res) => {
    const user = req.user!;
    const { teamId } = req.query;
    const allActive = await repos.emergencies.listActive({ teamId: teamId as string });
    const emergencies = user.role === 'rescuer' || user.role === 'admin'
      ? allActive
      : allActive.filter(e => e.senderId === user.sub || (e.teamId && user.teams.includes(e.teamId)));

    return sendOk(res, emergencies);
  });

  router.get('/active', authGuard.requireAuth, listActiveHandler);
  router.get('/sos', authGuard.requireAuth, listActiveHandler);
  router.get('/', authGuard.requireAuth, listActiveHandler);

  router.post(
    '/:id/acknowledge',
    authGuard.requireAuth,
    authGuard.requireRole(['guide', 'rescuer', 'admin']),
    asyncHandler(async (req, res) => {
      const updated = await repos.emergencies.acknowledge(req.params.id as string, req.user!.sub);
      return sendOk(res, updated);
    })
  );

  router.post('/:id/resolve', authGuard.requireAuth, validateBody(resolveSosSchema), asyncHandler(async (req, res) => {
    const id = req.params.id as string;
    const { notes } = req.body;
    const user = req.user!;

    const existing = await repos.emergencies.findById(id);
    if (!existing) {
      throw new NotFoundError('Emergency incident not found', 'EMERGENCY_NOT_FOUND');
    }

    const isReporter = existing.senderId === user.sub;
    if (!canResolveEmergency(user.role, isReporter)) {
      throw new ForbiddenError('Only the reporter, search and rescue personnel, or administrators can resolve an SOS');
    }

    const resolved = await repos.emergencies.resolve(id, user.displayName, notes);
    return sendOk(res, {
      emergencyId: resolved.id,
      status: resolved.status,
      resolvedBy: resolved.resolvedBy,
      resolvedAt: resolved.resolvedAt,
      notes: resolved.notes,
    });
  }));

  return router;
}
