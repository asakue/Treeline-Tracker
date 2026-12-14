/**
 * @fileoverview Shared infrastructure paths
 *
 * Single source of truth for where durable state lives, so every adapter (auth store,
 * server data store, future SQLite/Postgres adapters) resolves the same directory.
 */

import path from 'node:path';

/**
 * Data directory resolution order:
 * 1. `TREELINE_DATA_DIR` (explicit, used by Docker volumes and tests)
 * 2. `<cwd>/.data` (local development default)
 */
export function resolveDataDirectory(): string {
  const configured = process.env.TREELINE_DATA_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.resolve(process.cwd(), '.data');
}
