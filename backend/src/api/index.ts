/**
 * @fileoverview Main API Router mounting all `/api/v1` route families
 */

import { Router } from 'express';
import { IRepositories } from '../repositories/interfaces.js';
import { TokenService } from '../auth/jwt.js';
import { mountApiRoutes } from './routes/index.js';

export function createApiRouter(repos: IRepositories, tokenService: TokenService): Router {
  const router = Router();

  // Health check endpoint
  router.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'treeline-backend',
      timestamp: new Date().toISOString(),
    });
  });

  // Mount API route families behind a single narrow interface
  mountApiRoutes(router, repos, tokenService);

  return router;
}
