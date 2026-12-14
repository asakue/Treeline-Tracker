import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { resilientStorage } from '@/shared/lib/resilient-storage';
import { resilientFetch } from '@/shared/lib/resilient-fetch';
import { OfflineQueue } from '@/core/transport/offline-queue';
import { TransportManager, ChaosSimulator, type TransportPacket } from '@/core/transport';
import { LocalStorageGroupRepository } from '@/core/repositories/local-storage-group-repository';
import { LocalStorageRouteRepository } from '@/core/repositories/local-storage-route-repository';
import { LocalStorageLocationRepository } from '@/core/repositories/local-storage-location-repository';
import { LocalStorageEmergencyRepository } from '@/core/repositories/local-storage-emergency-repository';
import { ViewErrorBoundary } from '@/shared/ui/feedback/view-error-boundary';
import { demoMode } from '@/core/demo/demo-mode';

describe('Fault Tolerance & Resilience Across User Scenarios', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    // The mesh failover path uses the demo radio; real delivery requires a configured broker.
    demoMode.setEnabled(true);
    void TransportManager.refreshMeshAvailability();
    resilientStorage.resetMemoryFallback();
    TransportManager.clearQueue();
    ChaosSimulator.updateConfig({
      forceOfflineInternet: false,
      forceOfflineMesh: false,
      packetDropRate: 0,
      batteryOverride: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Resilient Client Storage (Corruption, QuotaExceeded, Private Mode)', () => {
    it('recovers cleanly from corrupted JSON and quarantines broken keys', () => {
      localStorage.setItem('treeline_weather_cache_v1', '{broken-json:::[');
      const result = resilientStorage.readJson('treeline_weather_cache_v1', { ok: false });
      expect(result).toEqual({ ok: false });
      expect(localStorage.getItem('treeline_weather_cache_v1')).toBeNull();
    });

    it('evicts low-priority caches on QuotaExceededError while preserving critical SOS & profile keys', () => {
      localStorage.setItem('treeline_weather_cache_v1', 'cached-weather');
      localStorage.setItem('treeline_offline_packet_queue', '[{"id":"sos-1"}]');
      localStorage.setItem('treeline_user_profile', '{"displayName":"Иван"}');

      const originalSetItem = window.localStorage.setItem;
      let throwOnce = true;

      window.localStorage.setItem = ((key: string, val: string) => {
        if (throwOnce && key === 'hiker_groups_data') {
          throwOnce = false;
          const quotaErr = new Error('Storage quota exceeded');
          quotaErr.name = 'QuotaExceededError';
          throw quotaErr;
        }
        return originalSetItem.call(window.localStorage, key, val);
      }) as typeof window.localStorage.setItem;

      try {
        const writeRes = resilientStorage.set('hiker_groups_data', '[{"id":"g1"}]');
        expect(writeRes.ok).toBe(true);
        expect(writeRes.usedFallback).toBe(false);
        expect(writeRes.evictedKeys).toContain('treeline_weather_cache_v1');

        // Low-priority cache evicted, critical keys preserved
        expect(localStorage.getItem('treeline_weather_cache_v1')).toBeNull();
        expect(localStorage.getItem('treeline_offline_packet_queue')).toBe('[{"id":"sos-1"}]');
        expect(localStorage.getItem('treeline_user_profile')).toBe('{"displayName":"Иван"}');
      } finally {
        window.localStorage.setItem = originalSetItem;
      }
    });

    it('falls back seamlessly to in-memory storage when localStorage throws SecurityError', () => {
      const originalSetItem = window.localStorage.setItem;
      const originalGetItem = window.localStorage.getItem;

      window.localStorage.setItem = (() => {
        const secErr = new Error('Access denied');
        secErr.name = 'SecurityError';
        throw secErr;
      }) as typeof window.localStorage.setItem;

      window.localStorage.getItem = (() => {
        const secErr = new Error('Access denied');
        secErr.name = 'SecurityError';
        throw secErr;
      }) as typeof window.localStorage.getItem;

      try {
        const writeRes = resilientStorage.set('private_mode_key', 'value-123');
        expect(writeRes.ok).toBe(true);
        expect(writeRes.usedFallback).toBe(true);
        expect(resilientStorage.get('private_mode_key')).toBe('value-123');
      } finally {
        window.localStorage.setItem = originalSetItem;
        window.localStorage.getItem = originalGetItem;
      }
    });
  });

  describe('2. Resilient Network Fetch (Retry on 5xx, No-Retry on 4xx, Timeout Abort)', () => {
    it('retries transient HTTP 503 responses and succeeds when backend recovers', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      vi.stubGlobal('fetch', fetchMock);

      const res = await resilientFetch('/api/groups', { retries: 2, retryDelayMs: 5 });
      expect(res.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('does not retry HTTP 400 validation errors', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ error: 'Bad Request' }), { status: 400 }));
      vi.stubGlobal('fetch', fetchMock);

      const res = await resilientFetch('/api/groups', {
        method: 'POST',
        retries: 2,
        retryDelayMs: 5,
      });
      expect(res.status).toBe(400);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('aborts hung requests cleanly when timeoutMs expires', async () => {
      const fetchMock = vi.fn().mockImplementation(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(init.signal?.reason || new Error('Aborted'));
            });
          })
      );
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        resilientFetch('/api/groups', { timeoutMs: 25, retries: 0 })
      ).rejects.toThrow(/Превышено время ожидания/);
    });
  });

  describe('3. OfflineQueue Corruption & SOS Priority Protection', () => {
    it('recovers from corrupted non-array queue data in localStorage without crashing', () => {
      localStorage.setItem('treeline_offline_packet_queue', '{"corrupted":true}');
      localStorage.setItem('treeline_dedup_packet_ids', 'not-valid-json');

      const queue = new OfflineQueue();
      expect(queue.count()).toBe(0);

      const added = queue.enqueue({
        id: 'pkt-recovery-1',
        type: 'LOCATION_UPDATE',
        priority: 'NORMAL',
        timestamp: Date.now(),
        createdAt: Date.now(),
        payload: { lat: 43.3, lon: 42.4 },
      });
      expect(added).toBe(true);
      expect(queue.count()).toBe(1);
    });

    it('filters out individual malformed packets while preserving valid ones', () => {
      localStorage.setItem(
        'treeline_offline_packet_queue',
        JSON.stringify([
          { bad: 'packet' },
          null,
          {
            id: 'pkt-valid-sos',
            type: 'SOS_ALERT',
            priority: 'EMERGENCY_SOS',
            timestamp: 1000,
            createdAt: 1000,
            payload: { urgent: true },
          },
        ])
      );

      const queue = new OfflineQueue();
      expect(queue.count()).toBe(1);
      expect(queue.getPendingPackets()[0].id).toBe('pkt-valid-sos');
    });

    it('preserves EMERGENCY_SOS packets during buffer overflow eviction and tracks retry counts', () => {
      const queue = new OfflineQueue();
      queue.clear();

      const sosPacket: TransportPacket = {
        id: 'pkt-sos-protected',
        type: 'SOS_ALERT',
        priority: 'EMERGENCY_SOS',
        timestamp: Date.now(),
        createdAt: Date.now(),
        payload: { message: 'SOS' },
      };
      queue.enqueue(sosPacket);

      for (let i = 0; i < 310; i++) {
        queue.enqueue({
          id: `pkt-norm-${i}`,
          type: 'LOCATION_UPDATE',
          priority: 'NORMAL',
          timestamp: Date.now() + i,
          createdAt: Date.now() + i,
          payload: { i },
        });
      }

      expect(queue.count()).toBe(300);
      const pending = queue.getPendingPackets();
      expect(pending[0].id).toBe('pkt-sos-protected');

      expect(queue.recordFailure('pkt-sos-protected')).toBe(1);
      expect(queue.recordFailure('pkt-sos-protected')).toBe(2);
      expect(queue.getPendingPackets()[0].retryCount).toBe(2);
    });
  });

  describe('4. TransportManager Real 5xx Failover & Concurrent Flush Deduplication', () => {
    it('fails over from Internet 503 to MeshCore, then to OfflineQueue when Mesh also drops', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response('Server overloaded', { status: 503 }));
      vi.stubGlobal('fetch', fetchMock);

      ChaosSimulator.updateConfig({
        forceOfflineInternet: false,
        forceOfflineMesh: false,
        packetDropRate: 0,
      });

      const meshFailover = await TransportManager.sendPacket({
        type: 'LOCATION_UPDATE',
        priority: 'NORMAL',
        timestamp: Date.now(),
        payload: { hikerId: 'h1', latitude: 43.35, longitude: 42.44 },
      });

      expect(meshFailover.delivered).toBe(true);
      expect(meshFailover.channel).toBe('MESH_CORE');

      // Now both Internet (503) and Mesh (offline) fail -> must persist into OFFLINE_QUEUE
      ChaosSimulator.updateConfig({ forceOfflineMesh: true });
      const offlineResult = await TransportManager.sendPacket({
        type: 'SOS_ALERT',
        priority: 'EMERGENCY_SOS',
        timestamp: Date.now(),
        payload: { senderId: 'h1', senderName: 'Анна', message: 'Нужна помощь' },
      });

      expect(offlineResult.delivered).toBe(false);
      expect(offlineResult.channel).toBe('OFFLINE_QUEUE');
      expect(TransportManager.getOfflineQueueCount()).toBe(1);

      // Server recovers (200) -> concurrent flushes deduplicate cleanly
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
      const [r1, r2] = await Promise.all([
        TransportManager.flushQueue(),
        TransportManager.flushQueue(),
      ]);

      expect(r1).toBe(1);
      expect(r2).toBe(1);
      expect(TransportManager.getOfflineQueueCount()).toBe(0);
    });
  });

  describe('5. Repositories Resilience Against Corrupted Local Data', () => {
    it('sanitizes corrupted records across Group, Route, Location, and Emergency repositories', async () => {
      localStorage.setItem(
        'hiker_groups_data',
        JSON.stringify([{ broken: true }, { id: 'g-ok', name: 'Эльбрус', hikers: [] }])
      );
      localStorage.setItem(
        'hiker_routes_data',
        JSON.stringify([null, { id: 'r-ok', name: 'Тропа', path: [[43.3, 42.4]] }])
      );
      localStorage.setItem('hiker_location_history', '["invalid-array-instead-of-map"]');
      localStorage.setItem(
        'hiker_emergency_events',
        JSON.stringify([{ bad: 1 }, { id: 'em-1', status: 'ACTIVE', acknowledgedBy: [] }])
      );

      const groupRepo = new LocalStorageGroupRepository();
      const routeRepo = new LocalStorageRouteRepository();
      const locRepo = new LocalStorageLocationRepository();
      const emRepo = new LocalStorageEmergencyRepository();

      const groups = await groupRepo.getGroups();
      expect(groups).toHaveLength(1);
      expect(groups[0].id).toBe('g-ok');

      const routes = await routeRepo.getRoutes(true);
      expect(routes).toHaveLength(1);
      expect(routes[0].id).toBe('r-ok');

      const history = await locRepo.getLocationHistory('hiker-1');
      expect(history).toEqual([]);

      const activeEmergencies = await emRepo.getActiveEvents();
      expect(activeEmergencies).toHaveLength(1);
      expect(activeEmergencies[0].id).toBe('em-1');
    });
  });

  describe('6. ViewErrorBoundary Auto-Recovery & Non-Destructive Cache Reset', () => {
    it('auto-resets when resetKey changes and preserves critical data on safe cache clear', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});

      localStorage.setItem('treeline_weather_cache_v1', 'bad-cache');
      localStorage.setItem('treeline_offline_packet_queue', '[{"id":"sos-keep"}]');

      let shouldThrow = true;
      const FlakyView = () => {
        if (shouldThrow) throw new Error('Simulated UI render failure');
        return <div>Раздел восстановлен</div>;
      };

      const { rerender } = render(
        <ViewErrorBoundary viewName="Карта" resetKey="view-1">
          <FlakyView />
        </ViewErrorBoundary>
      );

      expect(screen.getByText('Сбой отображения раздела')).toBeInTheDocument();

      // Clicking safe cache reset clears non-critical cache but keeps SOS queue intact
      shouldThrow = false;
      const clearCacheBtn = screen.getByRole('button', {
        name: /Очистить временный кэш/i,
      });
      fireEvent.click(clearCacheBtn);

      expect(screen.getByText('Раздел восстановлен')).toBeInTheDocument();
      expect(localStorage.getItem('treeline_weather_cache_v1')).toBeNull();
      expect(localStorage.getItem('treeline_offline_packet_queue')).toBe('[{"id":"sos-keep"}]');

      // Also verify resilientStorage.clearNonCriticalUiCaches directly preserves critical keys
      localStorage.setItem('treeline_battery_drain_history', '[]');
      resilientStorage.clearNonCriticalUiCaches();
      expect(localStorage.getItem('treeline_battery_drain_history')).toBeNull();
      expect(localStorage.getItem('treeline_offline_packet_queue')).toBe('[{"id":"sos-keep"}]');

      // Verify resetKey auto-recovers without manual click
      shouldThrow = true;
      rerender(
        <ViewErrorBoundary viewName="Карта" resetKey="view-1">
          <FlakyView />
        </ViewErrorBoundary>
      );
      expect(screen.getByText('Сбой отображения раздела')).toBeInTheDocument();

      shouldThrow = false;
      rerender(
        <ViewErrorBoundary viewName="Трекер" resetKey="view-2">
          <FlakyView />
        </ViewErrorBoundary>
      );
      expect(screen.getByText('Раздел восстановлен')).toBeInTheDocument();
    });
  });
});
