import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Boundary gate between the two server contours (ADR-020).
 *
 * Next.js owns the application's own data and sessions; `backend/` is an optional realtime service
 * under `/api/v1`. These assertions make an accidental third overlap impossible to merge silently.
 */

const ROOT = process.cwd();
const NEXT_API_DIR = path.join(ROOT, 'src', 'app', 'api');
const BACKEND_ROUTE_REGISTRY = path.join(ROOT, 'backend', 'src', 'api', 'routes', 'index.ts');
const ADR = path.join(ROOT, 'docs', '03-architecture', 'adr', 'ADR-020-backend-boundary.md');

/** Application CRUD resources that must never be served by both contours. */
const APP_ONLY_RESOURCES = ['groups', 'routes', 'locations', 'profile', 'search-areas'];

function listNextRoutes(): string[] {
  const routes: string[] = [];

  const walk = (directory: string, segments: string[]) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('__')) continue; // test folders
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full, [...segments, entry.name]);
        continue;
      }
      if (entry.name === 'route.ts') {
        const cleaned = segments.filter((segment) => !/^_/.test(segment));
        routes.push('/api/' + cleaned.join('/'));
      }
    }
  };

  walk(NEXT_API_DIR, []);
  return routes.sort();
}

function listBackendFamilies(): string[] {
  const source = fs.readFileSync(BACKEND_ROUTE_REGISTRY, 'utf8');
  return Array.from(source.matchAll(/router\.use\('([^']+)'/g))
    .map((match) => match[1].replace(/^\//, ''))
    .sort();
}

describe('Backend boundary (ADR-020)', () => {
  const nextRoutes = listNextRoutes();
  const backendFamilies = listBackendFamilies();

  it('keeps the Next.js API surface explicit', () => {
    // Adding a route is a deliberate act: extend this list together with the ADR.
    expect(nextRoutes).toEqual([
      '/api/account',
      '/api/account/export',
      '/api/admin/audit',
      '/api/auth/guest',
      '/api/auth/login',
      '/api/auth/logout',
      '/api/auth/mfa/confirm',
      '/api/auth/mfa/disable',
      '/api/auth/mfa/enroll',
      '/api/auth/mfa/verify',
      '/api/auth/password/request-reset',
      '/api/auth/password/reset',
      '/api/auth/refresh',
      '/api/auth/register',
      '/api/auth/session',
      '/api/emergency',
      '/api/genkit/[...flow]',
      '/api/groups',
      '/api/health',
      '/api/locations',
      '/api/mesh/ticket',
      '/api/navigation/evaluate',
      '/api/profile',
      '/api/routes',
      '/api/routes/classify',
      '/api/search-areas',
    ]);
  });

  it('never serves the application under the backend prefix', () => {
    for (const route of nextRoutes) {
      expect(route.startsWith('/api/v1')).toBe(false);
    }
  });

  it('keeps the realtime service to its declared families', () => {
    expect(backendFamilies).toEqual([
      'auth',
      'emergency',
      'geofences',
      'mesh',
      'teams',
      'telemetry',
      'tracks',
      'waypoints',
    ]);
  });

  it('does not duplicate application CRUD resources in the realtime service', () => {
    for (const resource of APP_ONLY_RESOURCES) {
      expect(backendFamilies).not.toContain(resource);
    }
  });

  it('documents the boundary', () => {
    expect(fs.existsSync(ADR)).toBe(true);
  });
});
