/**
 * @fileoverview Mesh Nodes & LoRa Packets REST API Routes
 * Endpoints: GET /nodes, POST /nodes, POST /nodes/heartbeat, GET /messages
 */

import { Router } from 'express';
import { z } from 'zod';
import { validateBody } from '../../middleware/validation.js';
import { NotFoundError } from '../../middleware/error-handler.js';
import { RouteContext, asyncHandler, sendOk } from './context.js';

const registerNodeSchema = z.object({
  nodeNum: z.number().int().positive(),
  nodeIdStr: z.string().min(2).max(20),
  shortName: z.string().max(10).optional(),
  longName: z.string().max(100).optional(),
  hwModel: z.string().optional(),
  macAddress: z.string().optional(),
  publicKey: z.string().optional(),
  teamId: z.string().uuid().optional(),
  role: z.string().optional().default('ROUTER_CLIENT'),
});

const heartbeatSchema = z.object({
  nodeNum: z.number().int().positive(),
  batteryLevel: z.number().int().min(0).max(100).optional(),
  voltage: z.number().optional(),
  channelUtilization: z.number().optional(),
  airUtilTx: z.number().optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  altitude: z.number().optional(),
});

export function registerMeshRoutes({ repos, authGuard }: RouteContext): Router {
  const router = Router();

  router.get('/nodes', authGuard.optionalAuth, asyncHandler(async (req, res) => {
    const { teamId, activeWithinMinutes } = req.query;
    const nodes = await repos.mesh.list({
      teamId: teamId as string,
      activeWithinMinutes: activeWithinMinutes ? parseInt(activeWithinMinutes as string, 10) : undefined,
    });
    return sendOk(res, nodes);
  }));

  router.post('/nodes', authGuard.optionalAuth, validateBody(registerNodeSchema), asyncHandler(async (req, res) => {
    const body = req.body;
    const node = await repos.mesh.registerNode({
      ...body,
      userId: req.user?.sub || null,
      teamId: body.teamId || null,
      shortName: body.shortName || null,
      longName: body.longName || null,
      hwModel: body.hwModel || null,
      macAddress: body.macAddress || null,
      publicKey: body.publicKey || null,
      batteryLevel: null,
      voltage: null,
      channelUtilization: null,
      airUtilTx: null,
      latitude: null,
      longitude: null,
      altitude: null,
      lastHeard: new Date(),
    });
    return sendOk(res, node, 201);
  }));

  router.post('/nodes/heartbeat', authGuard.optionalAuth, validateBody(heartbeatSchema), asyncHandler(async (req, res) => {
    const { nodeNum, ...vitals } = req.body;
    const updated = await repos.mesh.updateHeartbeat(nodeNum, vitals);

    if (!updated) {
      throw new NotFoundError(`Mesh node ${nodeNum} not registered`, 'NODE_NOT_FOUND');
    }

    return sendOk(res, {
      nodeNum: updated.nodeNum,
      status: 'ONLINE',
      lastHeard: updated.lastHeard,
    });
  }));

  router.get('/messages', authGuard.optionalAuth, asyncHandler(async (req, res) => {
    const { teamId, limit } = req.query;
    const messages = await repos.mesh.getMessages({
      teamId: teamId as string,
      limit: limit ? parseInt(limit as string, 10) : 100,
    });
    return sendOk(res, messages);
  }));

  return router;
}
