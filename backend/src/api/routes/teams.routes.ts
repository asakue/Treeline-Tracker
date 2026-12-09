/**
 * @fileoverview Teams REST API Routes
 * Endpoints: GET /, POST /, GET /:id, PUT /:id (OCC), DELETE /:id, POST /:id/members, DELETE /:id/members/:userId
 */

import { Router } from 'express';
import { z } from 'zod';
import { validateBody } from '../../middleware/validation.js';
import { NotFoundError, ForbiddenError } from '../../middleware/error-handler.js';
import { RouteContext, asyncHandler, sendOk } from './context.js';

const createTeamSchema = z.object({
  name: z.string().min(2).max(100),
  callsign: z.string().min(2).max(20).optional(),
  description: z.string().optional(),
  location: z.string().optional().default(''),
  distance: z.string().optional().default('0 км'),
  difficulty: z.string().optional().default('Средне'),
  safeRadiusMeters: z.number().positive().optional().default(500.0),
  sharedKeyId: z.string().optional(),
  startDate: z.string().optional(),
  leaderName: z.string().optional(),
});

const updateTeamSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  callsign: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  distance: z.string().optional(),
  difficulty: z.string().optional(),
  safeRadiusMeters: z.number().positive().optional(),
  status: z.enum(['PLANNING', 'ACTIVE', 'PAUSED', 'COMPLETED', 'EMERGENCY']).optional(),
  version: z.number().int().min(1),
});

const addMemberSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(['LEADER', 'GUIDE', 'MEDIC', 'MEMBER', 'RESCUER']).optional().default('MEMBER'),
});

export function registerTeamsRoutes({ repos, authGuard }: RouteContext): Router {
  const router = Router();

  async function requireExistingTeam(id: string) {
    const team = await repos.teams.findById(id);
    if (!team) {
      throw new NotFoundError('Team not found', 'TEAM_NOT_FOUND');
    }
    return team;
  }

  router.get('/', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const { status } = req.query;
    const user = req.user!;
    const filter = user.role === 'admin' || user.role === 'rescuer'
      ? { status: status as string }
      : { status: status as string, userId: user.sub };

    const teamsList = await repos.teams.list(filter);
    return sendOk(res, teamsList);
  }));

  router.post(
    '/',
    authGuard.requireAuth,
    authGuard.requireRole(['guide', 'rescuer', 'admin']),
    validateBody(createTeamSchema),
    asyncHandler(async (req, res) => {
      const user = req.user!;
      const body = req.body;

      const team = await repos.teams.create({
        ...body,
        createdByUserId: user.sub,
        adminId: user.role === 'admin' ? user.sub : null,
        leaderName: body.leaderName || user.displayName,
        status: 'ACTIVE',
      });

      return sendOk(res, team, 201);
    })
  );

  router.get('/:id', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const id = req.params.id as string;
    const team = await requireExistingTeam(id);
    const [members, activeGeofences] = await Promise.all([
      repos.teams.getMembers(id),
      repos.geofences.list({ teamId: id, activeOnly: true }),
    ]);

    return sendOk(res, {
      ...team,
      members,
      geofences: activeGeofences,
    });
  }));

  router.put('/:id', authGuard.requireAuth, validateBody(updateTeamSchema), asyncHandler(async (req, res) => {
    const id = req.params.id as string;
    const { version, ...updateFields } = req.body;
    const user = req.user!;

    const team = await requireExistingTeam(id);
    const members = await repos.teams.getMembers(id);
    const isLeader = members.some(m => m.userId === user.sub && m.role === 'LEADER');
    const isCreator = team.createdByUserId === user.sub;

    if (user.role !== 'admin' && !isLeader && !isCreator) {
      throw new ForbiddenError('Only team leaders or administrators can modify team details');
    }

    const updated = await repos.teams.update(id, version, updateFields);
    return sendOk(res, updated);
  }));

  router.delete('/:id', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const id = req.params.id as string;
    const user = req.user!;
    const team = await requireExistingTeam(id);

    if (user.role !== 'admin' && team.createdByUserId !== user.sub) {
      throw new ForbiddenError('Only team creator or administrator can delete team');
    }

    const deleted = await repos.teams.delete(id);
    return sendOk(res, { deleted });
  }));

  router.post('/:id/members', authGuard.requireAuth, validateBody(addMemberSchema), asyncHandler(async (req, res) => {
    const id = req.params.id as string;
    const { userId, role } = req.body;

    await requireExistingTeam(id);
    const member = await repos.teams.addMember(id, userId, role);
    return sendOk(res, member, 201);
  }));

  router.delete('/:id/members/:userId', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const id = req.params.id as string;
    const userId = req.params.userId as string;
    const user = req.user!;
    const team = await requireExistingTeam(id);

    if (user.role !== 'admin' && team.createdByUserId !== user.sub && user.sub !== userId) {
      throw new ForbiddenError('Forbidden to remove member');
    }

    const removed = await repos.teams.removeMember(id, userId);
    return sendOk(res, { removed });
  }));

  return router;
}
