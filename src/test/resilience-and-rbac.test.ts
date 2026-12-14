import { describe, it, expect, beforeEach, vi } from 'vitest';
import { validateAndIncrementVersion, ConcurrencyConflictError, withOccRetry, type VersionedEntity } from '@/core/domain/occ';
import { Rbac, ROLE_PERMISSIONS, canRole } from '@/core/security/rbac-service';
import { TransportManager } from '@/core/transport';
import { ChaosSimulator } from '@/core/transport/chaos-simulator';
import { AuditLogger } from '@/core/transport/audit-logger';
import { demoMode } from '@/core/demo/demo-mode';

describe('Resilience, OCC, RBAC & Transport Integration Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Mesh failover is exercised with the documented demo radio: real delivery needs a broker.
    demoMode.setEnabled(true);
    void TransportManager.refreshMeshAvailability();
    ChaosSimulator.updateConfig({
      forceOfflineInternet: false,
      forceOfflineMesh: false,
      packetDropRate: 0,
      batteryOverride: null,
    });
  });

  describe('1. Optimistic Concurrency Control (OCC) Engine', () => {
    it('successfully increments entity version on matching version', () => {
      const currentEntity: VersionedEntity & { name: string } = {
        id: 'route-caucasus-1',
        name: 'Перевал Азау',
        version: 1,
      };

      const result = validateAndIncrementVersion(currentEntity, {
        name: 'Перевал Азау (Новый трек)',
        expectedVersion: 1,
      });

      expect(result.newVersion).toBe(2);
      expect(result.updated.version).toBe(2);
      expect(result.updated.name).toBe('Перевал Азау (Новый трек)');
      expect(result.updated.updatedAt).toBeDefined();
    });

    it('throws ConcurrencyConflictError when expectedVersion does not match current version', () => {
      const currentEntity = {
        id: 'group-777',
        name: 'Экспедиция 2026',
        version: 3,
      };

      expect(() => {
        validateAndIncrementVersion(currentEntity, {
          name: 'Конфликтное переименование',
          expectedVersion: 2,
        });
      }).toThrowError(ConcurrencyConflictError);
    });

    it('defaults unversioned entities to version 1 and increments to 2', () => {
      const unversioned: VersionedEntity & { name: string } = {
        id: 'legacy-route',
        name: 'Старая тропа',
      };

      const result = validateAndIncrementVersion(unversioned, {
        name: 'Старая тропа (обновлено)',
      });

      expect(result.newVersion).toBe(2);
      expect(result.updated.version).toBe(2);
    });

    it('withOccRetry automatically retries mutation when version conflict is resolved on next fetch', async () => {
      let currentDbState: VersionedEntity & { title: string } = {
        id: 'route-caucasus-occ',
        title: 'Маршрут А',
        version: 1,
      };

      let attemptCount = 0;
      const fetchLatest = vi.fn().mockImplementation(async () => {
        return { ...currentDbState };
      });

      const mutate = vi.fn().mockImplementation(async (latest: typeof currentDbState) => {
        attemptCount++;
        if (attemptCount === 1) {
          // Simulate concurrent edit by another user updating DB to version 2
          currentDbState = { ...currentDbState, title: 'Маршрут А (изменено другим гидом)', version: 2 };
          // Attempting update with outdated expectedVersion 1 triggers conflict
          throw new ConcurrencyConflictError(latest.id, 1, 2);
        }
        // Second attempt receives latest (version 2) and succeeds with version 3
        const { updated } = validateAndIncrementVersion(latest, {
          title: 'Маршрут А (актуализирован)',
          expectedVersion: latest.version,
        });
        currentDbState = updated;
        return updated;
      });

      const finalResult = await withOccRetry<typeof currentDbState, typeof currentDbState>(
        fetchLatest,
        mutate,
        { maxRetries: 3, initialDelayMs: 1 }
      );
      expect(finalResult.version).toBe(3);
      expect(finalResult.title).toBe('Маршрут А (актуализирован)');
      expect(mutate).toHaveBeenCalledTimes(2);
    });
  });

  describe('2. Role-Based Access Control (RBAC) & Multi-Factor Authentication', () => {
    it('enforces distinct permission matrix across roles', () => {
      expect(ROLE_PERMISSIONS.hiker.permissions.canCreateGroup).toBe(false);
      expect(ROLE_PERMISSIONS.hiker.permissions.canTriggerSOS).toBe(true);

      expect(ROLE_PERMISSIONS.guide.permissions.canCreateGroup).toBe(true);
      expect(ROLE_PERMISSIONS.guide.permissions.canDrawRoute).toBe(true);
      expect(ROLE_PERMISSIONS.guide.permissions.canAccessSARAI).toBe(false);

      expect(ROLE_PERMISSIONS.rescuer.permissions.canAccessSARAI).toBe(true);
      expect(ROLE_PERMISSIONS.rescuer.permissions.canAcknowledgeEmergency).toBe(true);
      expect(ROLE_PERMISSIONS.rescuer.requiresMfa).toBe(true);

      expect(ROLE_PERMISSIONS.admin.permissions.canCreateGroup).toBe(true);
      expect(ROLE_PERMISSIONS.admin.permissions.canAccessChaosSimulator).toBe(true);
      expect(ROLE_PERMISSIONS.admin.requiresMfa).toBe(true);
    });

    it('gates the interface from the server-assigned role (no client escalation)', () => {
      // Roles cannot be switched from the browser: the session is the only source.
      expect(Rbac.canRoleChangeFromClient()).toBe(false);

      const asHiker = { canCreateGroup: canRole('hiker', 'canCreateGroup'), sos: canRole('hiker', 'canTriggerSOS') };
      expect(asHiker).toEqual({ canCreateGroup: false, sos: true });

      const asGuide = { canCreateGroup: canRole('guide', 'canCreateGroup') };
      expect(asGuide.canCreateGroup).toBe(true);

      // A rescuer holds SAR access, but it stays closed until MFA is confirmed.
      expect(canRole('rescuer', 'canAccessSARAI')).toBe(false);
      expect(canRole('rescuer', 'canAccessSARAI', { isMfaVerified: true })).toBe(true);
    });

    it('never grants MFA from a locally typed code — the server must confirm it', async () => {
      expect(ROLE_PERMISSIONS.rescuer.requiresMfa).toBe(true);
      expect(Rbac.getSession().role).toBe('hiker');

      // Before the server answers, the flag stays false: this used to become true for any 6 digits.
      expect(Rbac.getSession().isMfaVerified).toBe(false);

      // No session/endpoint in this unit test, so the server call fails and MFA stays closed.
      await expect(Rbac.verifyMfa('654321')).resolves.toBe(false);
      expect(Rbac.getSession().isMfaVerified).toBe(false);

      await expect(Rbac.verifyMfa('abc')).resolves.toBe(false);
    });

    it('applies a server session and supports seamless account linking', () => {
      const applied = Rbac.applyServerSession({
        user: {
          id: 'anon_test_guest',
          email: null,
          displayName: 'Таёжный гость',
          role: 'guide',
          isAnonymous: true,
          isMfaVerified: false,
        },
        accessToken: 'signed.jwt.value',
        accessTokenExpiresAt: Date.now() + 900_000,
        refreshTokenExpiresAt: Date.now() + 86_400_000,
      });
      expect(applied.isAnonymous).toBe(true);
      expect(applied.displayName).toBe('Таёжный гость');
      expect(applied.role).toBe('guide');

      const anonSession = Rbac.getSession();
      expect(anonSession.isAnonymous).toBe(true);
      expect(anonSession.displayName).toBe('Таёжный гость');

      // Link to Google account
      Rbac.linkAccount('hiker@gmail.com', 'Михаил Таёжный');
      const linkedSession = Rbac.getSession();
      expect(linkedSession.isAnonymous).toBe(false);
      expect(linkedSession.email).toBe('hiker@gmail.com');
      expect(linkedSession.provider).toBe('google');
    });

    it('clears session securely on sign-out', async () => {
      Rbac.applyServerSession({
        user: {
          id: 'usr_guide_1',
          email: 'guide@mountains.ru',
          displayName: 'Инструктор Сергей',
          role: 'guide',
          isAnonymous: false,
          isMfaVerified: true,
        },
        accessToken: 'signed.jwt.value',
        accessTokenExpiresAt: Date.now() + 900_000,
        refreshTokenExpiresAt: Date.now() + 86_400_000,
      });
      expect(Rbac.getSession().isAnonymous).toBe(false);

      await Rbac.signOut();
      expect(Rbac.getSession().isAnonymous).toBe(true);
      expect(Rbac.getSession().role).toBe('hiker');
    });
  });

  describe('3. Resilient Transport Layer & Failover Pipeline', () => {
    it('detects primary internet connection and reports INTERNET channel', () => {
      ChaosSimulator.updateConfig({
        forceOfflineInternet: false,
        forceOfflineMesh: false,
      });

      const status = TransportManager.getStatus();
      expect(status.activeChannel).toBe('INTERNET');
      expect(status.isInternetOnline).toBe(true);
    });

    it('fails over to MESH_CORE when Internet drops', () => {
      ChaosSimulator.updateConfig({
        forceOfflineInternet: true,
        forceOfflineMesh: false,
      });

      const status = TransportManager.getStatus();
      expect(status.activeChannel).toBe('MESH_CORE');
      expect(status.isInternetOnline).toBe(false);
      expect(status.isMeshOnline).toBe(true);
      expect(status.meshSignalDbm).toBeDefined();
    });

    it('fails over to OFFLINE_QUEUE when both Internet and Mesh are down', async () => {
      ChaosSimulator.updateConfig({
        forceOfflineInternet: true,
        forceOfflineMesh: true,
      });

      const status = TransportManager.getStatus();
      expect(status.activeChannel).toBe('OFFLINE_QUEUE');

      const sendResult = await TransportManager.sendPacket({
        type: 'LOCATION_UPDATE',
        priority: 'NORMAL',
        timestamp: Date.now(),
        payload: { lat: 43.5, lon: 42.1 },
      });

      expect(sendResult.delivered).toBe(false);
      expect(sendResult.channel).toBe('OFFLINE_QUEUE');

      const updatedStatus = TransportManager.getStatus();
      expect(updatedStatus.queuedCount).toBeGreaterThan(0);
    });

    it('flushes offline queue when connection is restored', async () => {
      // Restore connection
      ChaosSimulator.updateConfig({
        forceOfflineInternet: false,
        forceOfflineMesh: false,
      });

      const flushedCount = await TransportManager.flushQueue();
      expect(flushedCount).toBeGreaterThanOrEqual(0);

      const status = TransportManager.getStatus();
      expect(status.queuedCount).toBe(0);
    });
  });

  describe('4. Chaos Simulator & Anomaly Injection', () => {
    it('drops packets when packetDropRate is 1.0 (100%)', () => {
      ChaosSimulator.updateConfig({ packetDropRate: 1.0 });
      expect(ChaosSimulator.shouldDropPacket()).toBe(true);
    });

    it('never drops packets when packetDropRate is 0.0 (0%)', () => {
      ChaosSimulator.updateConfig({ packetDropRate: 0.0 });
      expect(ChaosSimulator.shouldDropPacket()).toBe(false);
    });

    it('allows battery override simulation', () => {
      ChaosSimulator.updateConfig({ batteryOverride: 12 });
      expect(ChaosSimulator.getConfig().batteryOverride).toBe(12);

      ChaosSimulator.updateConfig({ batteryOverride: null });
      expect(ChaosSimulator.getConfig().batteryOverride).toBeNull();
    });
  });

  describe('5. Real-Time Audit Logger Stream', () => {
    it('logs structured events and notifies subscribers', () => {
      let notifiedCategory = '';

      const unsubscribe = AuditLogger.subscribe((entry) => {
        notifiedCategory = entry.category;
      });

      const entry = AuditLogger.log('OCC', 'Проверка версии маршрута №12 успешна');
      expect(entry.category).toBe('OCC');
      expect(notifiedCategory).toBe('OCC');

      const occEntries = AuditLogger.getEntries('OCC');
      expect(occEntries.length).toBeGreaterThan(0);
      expect(occEntries[0].message).toContain('Проверка версии');

      unsubscribe();
    });

    it('clears audit logs cleanly', () => {
      AuditLogger.log('TRANSPORT', 'Тестовый пакет отправлен');
      AuditLogger.clear();

      // Clear records an audit entry that it was cleared
      const entries = AuditLogger.getEntries();
      expect(entries.length).toBe(1);
      expect(entries[0].category).toBe('AUTH');
      expect(entries[0].message).toContain('Журнал аудита очищен');
    });
  });
});
