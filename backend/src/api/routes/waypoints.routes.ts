/**
 * @fileoverview Waypoints REST API Routes
 * Endpoints: GET /, POST /, GET /:id, DELETE /:id
 */

import { Router } from 'express';
import { z } from 'zod';
import { validateBody } from '../../middleware/validation.js';
import { NotFoundError } from '../../middleware/error-handler.js';
import { RouteContext, asyncHandler, sendOk } from './context.js';

const createWaypointSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  symbol: z.string().optional().default('WAYPOINT'),
  milStd2525Code: z.string().optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  altitude: z.number().optional(),
  trackId: z.string().uuid().optional(),
  teamId: z.string().uuid().optional(),
  sequenceOrder: z.number().int().optional().default(0),
  isHazard: z.boolean().optional().default(false),
  hazardRadiusMeters: z.number().min(0).optional().default(0.0),
});

export function registerWaypointsRoutes({ repos, authGuard }: RouteContext): Router {
  const router = Router();

  router.get('/', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const { trackId, teamId } = req.query;
    const waypoints = await repos.waypoints.list({
      trackId: trackId as string,
      teamId: teamId as string,
    });
    return sendOk(res, waypoints);
  }));

  router.post('/', authGuard.requireAuth, validateBody(createWaypointSchema), asyncHandler(async (req, res) => {
    const user = req.user!;
    const body = req.body;

    const waypoint = await repos.waypoints.create({
      ...body,
      createdByUserId: user.sub,
      trackId: body.trackId || null,
      teamId: body.teamId || null,
    });

    return sendOk(res, waypoint, 201);
  }));

  router.get('/:id', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const waypoint = await repos.waypoints.findById(req.params.id as string);
    if (!waypoint) {
      throw new NotFoundError('Waypoint not found', 'WAYPOINT_NOT_FOUND');
    }
    return sendOk(res, waypoint);
  }));

  router.delete('/:id', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const deleted = await repos.waypoints.delete(req.params.id as string);
    if (!deleted) {
      throw new NotFoundError('Waypoint not found', 'WAYPOINT_NOT_FOUND');
    }
    return sendOk(res, { deleted: true });
  }));

  return router;
}
