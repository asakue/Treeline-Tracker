'use client';

import { useState, useEffect, useCallback, useMemo, useSyncExternalStore } from 'react';
import type { Route } from '@/core/domain/types';
import { routeRepository } from '@/infrastructure/repositories';
import { resilientStorage } from '@/shared/lib/resilient-storage';
import { demoMode } from '@/core/demo/demo-mode';
import { createDemoRoutes } from '@/core/demo/demo-dataset';

const ROUTES_STORAGE_KEY = 'hiker_routes_data';

export const useRoutes = () => {
  const [routes, setRoutes] = useState<Route[]>([]);
  const [archivedRoutes, setArchivedRoutes] = useState<Route[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);

  const loadRoutes = useCallback(async () => {
    try {
      const [active, archived] = await Promise.all([
        routeRepository.getActiveRoutes(),
        routeRepository.getArchivedRoutes(),
      ]);
      setRoutes(active);
      setArchivedRoutes(archived);
    } catch (error) {
      console.error('Failed to load routes via repository:', error);
    } finally {
      setIsLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadRoutes();

    const handleUpdate = () => {
      loadRoutes();
    };

    const handleCrossTabStorage = (e: StorageEvent) => {
      if (e.key === ROUTES_STORAGE_KEY) {
        loadRoutes();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('hiker_routes_updated', handleUpdate);
      window.addEventListener('storage', handleCrossTabStorage);
      return () => {
        window.removeEventListener('hiker_routes_updated', handleUpdate);
        window.removeEventListener('storage', handleCrossTabStorage);
      };
    }
  }, [loadRoutes]);

  const saveRoutes = useCallback(async (updatedRoutes: Route[]) => {
    try {
      setRoutes(updatedRoutes.filter((r) => !r.isArchived));
      setArchivedRoutes(updatedRoutes.filter((r) => !!r.isArchived));
      if (typeof window !== 'undefined') {
        resilientStorage.writeJson(ROUTES_STORAGE_KEY, updatedRoutes);
        window.dispatchEvent(new Event('hiker_routes_updated'));
      }
    } catch (error) {
      console.error('Failed to save routes:', error);
    }
  }, []);

  const addRoute = useCallback(async (newRouteData: Omit<Route, 'id'>) => {
    const newRoute: Route = {
      ...newRouteData,
      id: `route-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      isArchived: false,
      createdAt: Date.now(),
    };

    await routeRepository.createRoute(newRoute);
    setRoutes((prev) => [newRoute, ...prev.filter((r) => r.id !== newRoute.id)]);

    return newRoute;
  }, []);

  const updateRoute = useCallback(
    async (id: string, updatedData: Omit<Route, 'id'>) => {
      const existing = routes.find((r) => r.id === id) || archivedRoutes.find((r) => r.id === id);
      if (!existing) return;

      const updatedRoute: Route = {
        ...existing,
        ...updatedData,
        id,
      };

      const saved = await routeRepository.updateRoute(updatedRoute);
      if (saved.isArchived) {
        setArchivedRoutes((prev) => prev.map((r) => (r.id === id ? saved : r)));
      } else {
        setRoutes((prev) => prev.map((r) => (r.id === id ? saved : r)));
      }
    },
    [routes, archivedRoutes]
  );

  const archiveRoute = useCallback(
    async (id: string) => {
      const target = routes.find((r) => r.id === id);
      if (!target) return null;

      const updated = await routeRepository.archiveRoute(id);
      if (updated) {
        setRoutes((prev) => prev.filter((r) => r.id !== id));
        setArchivedRoutes((prev) => [updated, ...prev.filter((r) => r.id !== id)]);
      }
      return updated;
    },
    [routes]
  );

  const restoreRoute = useCallback(
    async (id: string) => {
      const target = archivedRoutes.find((r) => r.id === id);
      if (!target) return null;

      const updated = await routeRepository.restoreRoute(id);
      if (updated) {
        setArchivedRoutes((prev) => prev.filter((r) => r.id !== id));
        setRoutes((prev) => [updated, ...prev.filter((r) => r.id !== id)]);
      }
      return updated;
    },
    [archivedRoutes]
  );

  const deleteRoute = useCallback(async (id: string) => {
    await routeRepository.deleteRoute(id);
    setRoutes((prev) => prev.filter((r) => r.id !== id));
    setArchivedRoutes((prev) => prev.filter((r) => r.id !== id));
  }, []);

  const clearArchive = useCallback(async () => {
    await routeRepository.clearArchive();
    setArchivedRoutes([]);
  }, []);

  // Demonstration routes are rendered in demo mode only and never reach the repository.
  const demoEnabled = useSyncExternalStore(demoMode.subscribe, demoMode.isEnabled, () => false);
  const visibleRoutes = useMemo(
    () => (demoEnabled ? [...createDemoRoutes(), ...routes] : routes),
    [demoEnabled, routes]
  );

  return {
    routes: visibleRoutes,
    archivedRoutes,
    allRoutes: [...visibleRoutes, ...archivedRoutes],
    addRoute,
    updateRoute,
    archiveRoute,
    restoreRoute,
    deleteRoute,
    clearArchive,
    isLoaded,
    setRoutes: saveRoutes,
    reload: loadRoutes,
  };
};
