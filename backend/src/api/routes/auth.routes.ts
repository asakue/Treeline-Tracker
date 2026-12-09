/**
 * @fileoverview Auth REST API Routes
 * Endpoints: /register, /login, /refresh, /logout, /me
 */

import { Router } from 'express';
import { z } from 'zod';
import { UserEntity } from '../../repositories/interfaces.js';
import { passwordService } from '../../auth/password.js';
import { validateBody } from '../../middleware/validation.js';
import { ConflictError, UnauthorizedError, ForbiddenError, NotFoundError } from '../../middleware/error-handler.js';
import { RouteContext, asyncHandler, sendOk } from './context.js';

const registerSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  displayName: z.string().min(2).max(100),
  role: z.enum(['hiker', 'guide', 'rescuer', 'admin']).optional().default('hiker'),
  phone: z.string().optional(),
  emergencyContact: z.string().optional(),
  publicKey: z.string().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  deviceInfo: z.string().optional(),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(20),
});

const logoutSchema = z.object({
  refreshToken: z.string().min(20),
});

function sanitizeUser(user: UserEntity): Omit<UserEntity, 'passwordHash'> {
  const { passwordHash: _, ...safeUser } = user;
  return safeUser;
}

export function registerAuthRoutes({ repos, tokenService, authGuard }: RouteContext): Router {
  const router = Router();

  router.post('/register', validateBody(registerSchema), asyncHandler(async (req, res) => {
    const { email, password, displayName, role, phone, emergencyContact, publicKey } = req.body;

    const existing = await repos.users.findByEmail(email);
    if (existing) {
      throw new ConflictError('User with this email already exists', 'EMAIL_ALREADY_EXISTS');
    }

    const passwordHash = await passwordService.hash(password);
    const user = await repos.users.create({
      email: email.toLowerCase(),
      passwordHash,
      displayName,
      role,
      phone: phone || null,
      emergencyContact: emergencyContact || null,
      publicKey: publicKey || null,
      keyFingerprint: null,
      privacyMode: 'NORMAL',
      isActive: true,
    });

    const tokens = await tokenService.issueInitialTokenPair(user, { ipAddress: req.socket?.remoteAddress });
    return sendOk(res, {
      user: sanitizeUser(user),
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
    }, 201);
  }));

  router.post('/login', validateBody(loginSchema), asyncHandler(async (req, res) => {
    const { email, password, deviceInfo } = req.body;
    const user = await repos.users.findByEmail(email);

    if (!user || !(await passwordService.verify(password, user.passwordHash))) {
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    if (!user.isActive) {
      throw new ForbiddenError('Account is disabled', 'ACCOUNT_DISABLED');
    }

    const teams = await repos.teams.getUserTeamIds(user.id);
    const tokens = await tokenService.issueInitialTokenPair(
      { ...user, teams },
      { deviceInfo, ipAddress: req.socket?.remoteAddress }
    );

    return sendOk(res, {
      user: sanitizeUser(user),
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
    });
  }));

  router.post('/refresh', validateBody(refreshSchema), asyncHandler(async (req, res) => {
    const { refreshToken } = req.body;
    const tokens = await tokenService.rotateRefreshToken(
      refreshToken,
      async (userId) => {
        const user = await repos.users.findById(userId);
        if (!user) return null;
        const teams = await repos.teams.getUserTeamIds(user.id);
        return { ...user, teams };
      },
      { ipAddress: req.socket?.remoteAddress }
    );

    return sendOk(res, {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
    });
  }));

  router.post('/logout', validateBody(logoutSchema), asyncHandler(async (req, res) => {
    await tokenService.logout(req.body.refreshToken);
    return sendOk(res, { revoked: true, message: 'Session terminated successfully' });
  }));

  router.get('/me', authGuard.requireAuth, asyncHandler(async (req, res) => {
    const userId = req.user!.sub;
    const user = await repos.users.findById(userId);
    if (!user) {
      throw new NotFoundError('User profile not found', 'USER_NOT_FOUND');
    }

    const teamIds = await repos.teams.getUserTeamIds(userId);
    return sendOk(res, {
      ...sanitizeUser(user),
      teams: teamIds,
    });
  }));

  return router;
}
