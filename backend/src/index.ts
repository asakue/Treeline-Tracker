/**
 * @fileoverview Backend Service Entrypoint
 * Bootstraps database connection, Express application, and handles graceful shutdown.
 */

import * as http from 'node:http';
import * as dotenv from 'dotenv';
import { db, queryClient } from './db/client.js';
import { runAutoMigrations } from './db/migrate.js';
import { createDrizzleRepositories } from './repositories/drizzle.repositories.js';
import { TokenService } from './auth/jwt.js';
import { rateLimiter } from './middleware/rate-limiter.js';
import { createApp } from './app.js';
import { loadBackendEnv } from './config/env.js';

dotenv.config();

async function bootstrap() {
  // Fail fast on insecure or incomplete configuration (no silent secret fallbacks).
  const env = loadBackendEnv();
  const PORT = env.port;
  const HOST = env.host;

  console.log(
    `[Treeline Backend] Starting (env=${env.nodeEnv}, cors origins=${env.corsOrigins.join(', ') || 'none'})`
  );

  // Auto-migrate schema on bootstrap if not already initialized
  await runAutoMigrations(queryClient);

  // Initialize Drizzle Repositories and Token Service
  const repos = createDrizzleRepositories(db);
  const tokenService = new TokenService(repos.tokens, env.jwtSecret);

  const app = createApp({
    repos,
    tokenService,
    rateLimiter,
    corsOrigins: env.corsOrigins,
  });

  const server = http.createServer(app);

  server.listen(PORT, HOST, () => {
    console.log(`[Treeline Backend] Server running at http://${HOST}:${PORT}`);
    console.log(`[Treeline Backend] API endpoints active under /api/v1`);
  });

  // Graceful Shutdown
  const shutdown = async (signal: string) => {
    console.log(`[Treeline Backend] Received ${signal}. Starting graceful shutdown...`);
    rateLimiter.destroy();

    server.close(async () => {
      console.log('[Treeline Backend] HTTP server closed.');
      try {
        await queryClient.end();
        console.log('[Treeline Backend] Database connection pool drained.');
      } catch (err) {
        console.error('[Treeline Backend] Error during pool drain:', err);
      }
      process.exit(0);
    });

    setTimeout(() => {
      console.error('[Treeline Backend] Force closing after 10s timeout');
      process.exit(1);
    }, 10000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('[Treeline Backend] Fatal startup error:', err);
  process.exit(1);
});
