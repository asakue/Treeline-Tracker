/**
 * @fileoverview LocalStorage & Server-Synched Implementation of IGroupRepository
 * Ensures resilient offline-first persistence of user-created groups and members,
 * with quota protection, corrupted-entry recovery, and store-and-forward queue sync.
 */

import type { IGroupRepository } from './interfaces';
import type { Group, Member, LocationUpdate } from '../domain/types';
import { GroupSchema } from '../domain/schemas';
import { Rbac } from '../security/rbac-service';
import {
  safeStorageGet,
  safeStorageWriteJson,
} from '@/shared/lib/resilient-storage';
import { resilientFetch, safeParseJson, toApiUrl } from '@/shared/lib/resilient-fetch';

const STORAGE_KEY = 'hiker_groups_data';

function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...extra,
    ...(typeof window !== 'undefined' ? Rbac.getAuthHeaders() : {}),
  };
}

function isVitestEnv(): boolean {
  return typeof process !== 'undefined' && Boolean(process.env?.VITEST);
}

function sanitizeGroupsList(raw: unknown): Group[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is Group => {
    if (!item || typeof item !== 'object') return false;
    const g = item as Partial<Group>;
    return typeof g.id === 'string' && g.id.length > 0 && typeof g.name === 'string' && Array.isArray(g.hikers);
  });
}

function enqueueGroupSyncFallback(
  action: 'POST' | 'PUT' | 'DELETE',
  payload: { id?: string; group?: Group }
): void {
  if (isVitestEnv()) return;
  import('@/core/transport')
    .then(({ TransportManager }) => {
      TransportManager.sendPacket({
        type: 'GROUP_SYNC',
        priority: 'HIGH',
        timestamp: Date.now(),
        payload: { action, ...payload },
      }).catch(() => {});
    })
    .catch(() => {});
}

export class LocalStorageGroupRepository implements IGroupRepository {
  private isClient(): boolean {
    return typeof window !== 'undefined';
  }

  async getGroups(): Promise<Group[]> {
    if (!this.isClient()) {
      return [];
    }

    try {
      const raw = safeStorageGet(STORAGE_KEY);
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return sanitizeGroupsList(parsed);
        }
      }

      // Try fetching from server API if local is empty
      try {
        const res = await resilientFetch(toApiUrl('/api/groups'), {
          headers: getAuthHeaders(),
          timeoutMs: 2500,
          retries: 1,
        });
        if (res.ok) {
          const json = await safeParseJson<{ success?: boolean; data?: unknown }>(res, {});
          if (json.success && Array.isArray(json.data)) {
            const sanitized = sanitizeGroupsList(json.data);
            this.save(sanitized);
            return sanitized;
          }
        }
      } catch {
        // Offline / network failure fallback
      }

      return [];
    } catch (err) {
      console.warn('Failed to parse groups from storage, recovering with empty list:', err);
      return [];
    }
  }

  async getGroupById(id: string): Promise<Group | null> {
    const groups = await this.getGroups();
    return groups.find((g) => g.id === id) || null;
  }

  async createGroup(group: Group): Promise<Group> {
    const validated = GroupSchema.parse(group);
    const groups = await this.getGroups();
    const updated = [...groups.filter((g) => g.id !== validated.id), validated];
    this.save(updated);

    if (this.isClient()) {
      resilientFetch(toApiUrl('/api/groups'), {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(validated),
        timeoutMs: 5000,
        retries: 1,
      })
        .then((res) => {
          if (!res.ok && res.status >= 500) {
            enqueueGroupSyncFallback('POST', { group: validated });
          }
        })
        .catch(() => {
          enqueueGroupSyncFallback('POST', { group: validated });
        });
    }

    return validated;
  }

  async updateGroup(group: Group): Promise<Group> {
    const validated = GroupSchema.parse(group);
    const groups = await this.getGroups();
    const index = groups.findIndex((g) => g.id === validated.id);

    if (index === -1) {
      const updated = [...groups, validated];
      this.save(updated);
      return validated;
    }

    const currentGroup = groups[index];
    const currentVersion = currentGroup.version ?? 1;
    const nextVersion = currentVersion + 1;

    const withOcc: Group = {
      ...validated,
      version: nextVersion,
      updatedAt: Date.now(),
    };

    const updated = [...groups];
    updated[index] = withOcc;
    this.save(updated);

    if (this.isClient()) {
      resilientFetch(toApiUrl('/api/groups'), {
        method: 'PUT',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(withOcc),
        timeoutMs: 5000,
        retries: 1,
      })
        .then((res) => {
          if (!res.ok && res.status >= 500) {
            enqueueGroupSyncFallback('PUT', { group: withOcc });
          }
        })
        .catch(() => {
          enqueueGroupSyncFallback('PUT', { group: withOcc });
        });
    }

    import('@/core/transport')
      .then(({ AuditLogger }) => {
        AuditLogger.log(
          'OCC',
          `[OCC] Группа "${withOcc.name}" успешно обновлена: версия v${currentVersion} -> v${nextVersion}`
        );
      })
      .catch(() => {});

    return withOcc;
  }

  async deleteGroup(id: string): Promise<boolean> {
    const groups = await this.getGroups();
    const filtered = groups.filter((g) => g.id !== id);
    if (filtered.length === groups.length) return false;
    this.save(filtered);

    if (this.isClient()) {
      resilientFetch(toApiUrl(`/api/groups?id=${encodeURIComponent(id)}`), {
        method: 'DELETE',
        headers: getAuthHeaders(),
        timeoutMs: 5000,
        retries: 1,
      })
        .then((res) => {
          if (!res.ok && res.status >= 500) {
            enqueueGroupSyncFallback('DELETE', { id });
          }
        })
        .catch(() => {
          enqueueGroupSyncFallback('DELETE', { id });
        });
    }

    return true;
  }

  async addMember(groupId: string, member: Member): Promise<Group> {
    const group = await this.getGroupById(groupId);
    if (!group) throw new Error(`Group ${groupId} not found`);

    const existingIndex = group.hikers.findIndex((h) => h.id === member.id);
    let updatedHikers: Member[];

    if (existingIndex >= 0) {
      updatedHikers = [...group.hikers];
      updatedHikers[existingIndex] = member;
    } else {
      updatedHikers = [...group.hikers, member];
    }

    const updatedGroup: Group = {
      ...group,
      hikers: updatedHikers,
    };

    return this.updateGroup(updatedGroup);
  }

  async removeMember(groupId: string, memberId: string): Promise<Group> {
    const group = await this.getGroupById(groupId);
    if (!group) throw new Error(`Group ${groupId} not found`);

    const updatedHikers = group.hikers.filter((h) => h.id !== memberId);
    const updatedGroup: Group = {
      ...group,
      hikers: updatedHikers,
    };

    return this.updateGroup(updatedGroup);
  }

  async updateMemberLocation(
    groupId: string,
    memberId: string,
    location: LocationUpdate
  ): Promise<Group> {
    const group = await this.getGroupById(groupId);
    if (!group) throw new Error(`Group ${groupId} not found`);

    const updatedHikers = group.hikers.map((hiker) => {
      if (hiker.id === memberId) {
        const latDir = location.latitude >= 0 ? 'с.ш.' : 'ю.ш.';
        const lonDir = location.longitude >= 0 ? 'в.д.' : 'з.д.';
        const formattedCoords = `${Math.abs(location.latitude).toFixed(4)}° ${latDir}, ${Math.abs(location.longitude).toFixed(4)}° ${lonDir}`;

        return {
          ...hiker,
          coords: formattedCoords,
          battery: location.batteryLevel !== undefined ? location.batteryLevel : hiker.battery,
          lastLocation: location,
          lastUpdate: 'только что',
          lastUpdateTimestamp: location.timestamp,
        };
      }
      return hiker;
    });

    const updatedGroup: Group = {
      ...group,
      hikers: updatedHikers,
    };

    return this.updateGroup(updatedGroup);
  }

  async resetToDefaults(): Promise<Group[]> {
    this.save([]);
    return [];
  }

  private save(groups: Group[]): void {
    if (!this.isClient()) return;
    const res = safeStorageWriteJson(STORAGE_KEY, groups);
    if (!res.ok) {
      console.warn('Groups saved in fallback memory due to storage quota limit.');
    }
    try {
      window.dispatchEvent(new Event('hiker_groups_updated'));
    } catch {
      // ignore event dispatch errors in restricted contexts
    }
  }
}
