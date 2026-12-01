/**
 * @fileoverview LocalStorage & Server-Synched Implementation of IRouteRepository
 * Provides resilient persistence, quota-safe storage, corrupted-entry recovery,
 * and automatic offline store-and-forward queuing for user-created routes.
 */

import type { IRouteRepository } from './interfaces';
import type { Route } from '../domain/types';
import { RouteSchema } from '../domain/schemas';
import { Rbac } from '../security/rbac-service';
import {
  safeStorageGet,
  safeStorageWriteJson,
} from '@/shared/lib/resilient-storage';
import { resilientFetch, safeParseJson, toApiUrl } from '@/shared/lib/resilient-fetch';

const STORAGE_KEY = 'hiker_routes_data';

function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...extra,
    ...(typeof window !== 'undefined' ? Rbac.getAuthHeaders() : {}),
  };
}

function isVitestEnv(): boolean {
  return typeof process !== 'undefined' && Boolean(process.env?.VITEST);
}

function sanitizeRoutesList(raw: unknown): Route[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is Route => {
    if (!item || typeof item !== 'object') return false;
    const r = item as Partial<Route>;
    return typeof r.id === 'string' && r.id.length > 0 && typeof r.name === 'string' && Array.isArray(r.path);
  });
}

function enqueueRouteSyncFallback(
  action: 'POST' | 'PUT' | 'DELETE',
  payload: { id?: string; route?: Route }
): void {
  if (isVitestEnv()) return;
  import('@/core/transport')
    .then(({ TransportManager }) => {
      TransportManager.sendPacket({
        type: 'ROUTE_SYNC',
        priority: 'HIGH',
        timestamp: Date.now(),
        payload: { action, ...payload },
      }).catch(() => {});
    })
    .catch(() => {});
}

export class LocalStorageRouteRepository implements IRouteRepository {
  private isClient(): boolean {
    return typeof window !== 'undefined';
  }

  async getRoutes(includeArchived = false): Promise<Route[]> {
    const all = await this.getAllRoutesInternal();
    return all.filter((r) => includeArchived || !r.isArchived);
  }

  async getActiveRoutes(): Promise<Route[]> {
    return this.getRoutes(false);
  }

  async getArchivedRoutes(): Promise<Route[]> {
    const all = await this.getAllRoutesInternal();
    return all.filter((r) => !!r.isArchived);
  }

  private async getAllRoutesInternal(): Promise<Route[]> {
    if (!this.isClient()) {
      return [];
    }
    try {
      const raw = safeStorageGet(STORAGE_KEY);
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return sanitizeRoutesList(parsed);
        }
      }

      // Sync from server if local storage is empty
      try {
        const res = await resilientFetch(toApiUrl('/api/routes?includeArchived=true'), {
          headers: getAuthHeaders(),
          timeoutMs: 2500,
          retries: 1,
        });
        if (res.ok) {
          const json = await safeParseJson<{ success?: boolean; data?: unknown }>(res, {});
          if (json.success && Array.isArray(json.data)) {
            const sanitized = sanitizeRoutesList(json.data);
            this.save(sanitized);
            return sanitized;
          }
        }
      } catch {
        // Offline fallback
      }

      return [];
    } catch (err) {
      console.warn('Failed to parse routes from storage, recovering cleanly:', err);
      return [];
    }
  }

  async getRouteById(id: string): Promise<Route | null> {
    const routes = await this.getAllRoutesInternal();
    return routes.find((r) => r.id === id) || null;
  }

  async createRoute(route: Route): Promise<Route> {
    const validated = RouteSchema.parse({
      ...route,
      isArchived: false,
      createdAt: route.createdAt || Date.now(),
    });
    const routes = await this.getAllRoutesInternal();
    const updated = [validated, ...routes.filter((r) => r.id !== validated.id)];
    this.save(updated);

    if (this.isClient()) {
      resilientFetch(toApiUrl('/api/routes'), {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(validated),
        timeoutMs: 5000,
        retries: 1,
      })
        .then((res) => {
          if (!res.ok && res.status >= 500) {
            enqueueRouteSyncFallback('POST', { route: validated });
          }
        })
        .catch(() => {
          enqueueRouteSyncFallback('POST', { route: validated });
        });
    }

    return validated;
  }

  async updateRoute(route: Route): Promise<Route> {
    const validated = RouteSchema.parse(route);
    const routes = await this.getAllRoutesInternal();
    const index = routes.findIndex((r) => r.id === validated.id);

    if (index === -1) {
      const updated = [validated, ...routes];
      this.save(updated);
      return validated;
    }

    const currentRoute = routes[index];
    const currentVersion = currentRoute.version ?? 1;
    const nextVersion = currentVersion + 1;

    const withOcc: Route = {
      ...validated,
      version: nextVersion,
      updatedAt: Date.now(),
    };

    const updated = [...routes];
    updated[index] = withOcc;
    this.save(updated);

    if (this.isClient()) {
      resilientFetch(toApiUrl('/api/routes'), {
        method: 'PUT',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(withOcc),
        timeoutMs: 5000,
        retries: 1,
      })
        .then((res) => {
          if (!res.ok && res.status >= 500) {
            enqueueRouteSyncFallback('PUT', { route: withOcc });
          }
        })
        .catch(() => {
          enqueueRouteSyncFallback('PUT', { route: withOcc });
        });
    }

    import('@/core/transport')
      .then(({ AuditLogger }) => {
        AuditLogger.log(
          'OCC',
          `[OCC] Маршрут "${withOcc.name}" успешно сохранен: версия v${currentVersion} -> v${nextVersion}`
        );
      })
      .catch(() => {});

    return withOcc;
  }

  async archiveRoute(id: string): Promise<Route | null> {
    const routes = await this.getAllRoutesInternal();
    const index = routes.findIndex((r) => r.id === id);
    if (index === -1) return null;

    const updatedRoute: Route = {
      ...routes[index],
      isArchived: true,
      archivedAt: Date.now(),
    };

    const validated = RouteSchema.parse(updatedRoute);
    const updated = [...routes];
    updated[index] = validated;
    this.save(updated);

    if (this.isClient()) {
      resilientFetch(toApiUrl('/api/routes'), {
        method: 'PUT',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(validated),
        timeoutMs: 5000,
        retries: 1,
      })
        .then((res) => {
          if (!res.ok && res.status >= 500) {
            enqueueRouteSyncFallback('PUT', { route: validated });
          }
        })
        .catch(() => {
          enqueueRouteSyncFallback('PUT', { route: validated });
        });
    }

    return validated;
  }

  async restoreRoute(id: string): Promise<Route | null> {
    const routes = await this.getAllRoutesInternal();
    const index = routes.findIndex((r) => r.id === id);
    if (index === -1) return null;

    const updatedRoute: Route = {
      ...routes[index],
      isArchived: false,
      archivedAt: undefined,
    };

    const validated = RouteSchema.parse(updatedRoute);
    const updated = [...routes];
    updated[index] = validated;
    this.save(updated);

    if (this.isClient()) {
      resilientFetch(toApiUrl('/api/routes'), {
        method: 'PUT',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(validated),
        timeoutMs: 5000,
        retries: 1,
      })
        .then((res) => {
          if (!res.ok && res.status >= 500) {
            enqueueRouteSyncFallback('PUT', { route: validated });
          }
        })
        .catch(() => {
          enqueueRouteSyncFallback('PUT', { route: validated });
        });
    }

    return validated;
  }

  async deleteRoute(id: string): Promise<boolean> {
    const routes = await this.getAllRoutesInternal();
    const filtered = routes.filter((r) => r.id !== id);
    if (filtered.length === routes.length) return false;
    this.save(filtered);

    if (this.isClient()) {
      resilientFetch(toApiUrl(`/api/routes?id=${encodeURIComponent(id)}`), {
        method: 'DELETE',
        headers: getAuthHeaders(),
        timeoutMs: 5000,
        retries: 1,
      })
        .then((res) => {
          if (!res.ok && res.status >= 500) {
            enqueueRouteSyncFallback('DELETE', { id });
          }
        })
        .catch(() => {
          enqueueRouteSyncFallback('DELETE', { id });
        });
    }

    return true;
  }

  async clearArchive(): Promise<boolean> {
    const routes = await this.getAllRoutesInternal();
    const filtered = routes.filter((r) => !r.isArchived);
    this.save(filtered);
    return true;
  }

  async resetToDefaults(): Promise<Route[]> {
    this.save([]);
    return [];
  }

  private save(routes: Route[]): void {
    if (!this.isClient()) return;
    const res = safeStorageWriteJson(STORAGE_KEY, routes);
    if (!res.ok) {
      console.warn('Routes saved in fallback memory due to storage quota limit.');
    }
    try {
      window.dispatchEvent(new Event('hiker_routes_updated'));
    } catch {
      // ignore
    }
  }
}
