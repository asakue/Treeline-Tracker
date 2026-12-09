/**
 * @fileoverview Unified API Route Registry
 * Exposes a single narrow entrypoint for mounting all v1 route families.
 */

import { Router } from 'express';
import { IRepositories } from '../../repositories/interfaces.js';
import { TokenService } from '../../auth/jwt.js';
import { createRouteContext } from './context.js';
import { registerAuthRoutes } from './auth.routes.js';
import { registerTeamsRoutes } from './teams.routes.js';
import { registerTracksRoutes } from './tracks.routes.js';
import { registerWaypointsRoutes } from './waypoints.routes.js';
import { registerGeofencesRoutes } from './geofences.routes.js';
import { registerTelemetryRoutes } from './telemetry.routes.js';
import { registerMeshRoutes } from './mesh.routes.js';
import { registerEmergencyRoutes } from './emergency.routes.js';

export function mountApiRoutes(
  router: Router,
  repos: IRepositories,
  tokenService: TokenService
): void {
  const ctx = createRouteContext(repos, tokenService);

  router.use('/auth', registerAuthRoutes(ctx));
  router.use('/teams', registerTeamsRoutes(ctx));
  router.use('/tracks', registerTracksRoutes(ctx));
  router.use('/waypoints', registerWaypointsRoutes(ctx));
  router.use('/geofences', registerGeofencesRoutes(ctx));
  router.use('/telemetry', registerTelemetryRoutes(ctx));
  router.use('/mesh', registerMeshRoutes(ctx));
  router.use('/emergency', registerEmergencyRoutes(ctx));
}
