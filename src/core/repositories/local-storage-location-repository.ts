/**
 * @fileoverview LocalStorage / In-Memory Implementation of ILocationRepository
 * Stores location telemetry and GPS tracking history with corruption & quota recovery.
 */

import type { ILocationRepository } from './interfaces';
import type { LocationUpdate } from '../domain/types';
import { LocationUpdateSchema } from '../domain/schemas';
import { resilientStorage } from '@/shared/lib/resilient-storage';

const LOCATION_HISTORY_KEY = 'hiker_location_history';
const MAX_HISTORY_POINTS_PER_HIKER = 1000;

function isHistoryMap(value: unknown): value is Record<string, LocationUpdate[]> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export class LocalStorageLocationRepository implements ILocationRepository {
  private isClient(): boolean {
    return typeof window !== 'undefined';
  }

  async getLastKnownLocation(hikerId: string): Promise<LocationUpdate | null> {
    const history = await this.getLocationHistory(hikerId);
    if (history.length === 0) return null;
    return history[history.length - 1];
  }

  async saveLocation(location: LocationUpdate): Promise<void> {
    const validated = LocationUpdateSchema.parse(location);
    if (!this.isClient()) return;

    try {
      const allHistory = this.getAllHistoryMap();
      const hikerHistory = Array.isArray(allHistory[validated.hikerId])
        ? allHistory[validated.hikerId]
        : [];

      const updatedHikerHistory = [...hikerHistory, validated].slice(-MAX_HISTORY_POINTS_PER_HIKER);
      allHistory[validated.hikerId] = updatedHikerHistory;

      const writeRes = resilientStorage.writeJson(LOCATION_HISTORY_KEY, allHistory);
      if (!writeRes.ok) {
        // Under severe quota pressure, trim history to latest 150 points per hiker and retry
        const compacted: Record<string, LocationUpdate[]> = {};
        for (const [id, pts] of Object.entries(allHistory)) {
          if (Array.isArray(pts)) {
            compacted[id] = pts.slice(-150);
          }
        }
        resilientStorage.writeJson(LOCATION_HISTORY_KEY, compacted);
      }
    } catch (err) {
      console.error('Failed to save location point:', err);
    }
  }

  async getLocationHistory(hikerId: string, sinceTimestamp?: number): Promise<LocationUpdate[]> {
    if (!this.isClient()) return [];

    try {
      const allHistory = this.getAllHistoryMap();
      const rawHistory = allHistory[hikerId];
      const history = Array.isArray(rawHistory) ? rawHistory : [];

      if (sinceTimestamp) {
        return history.filter((p) => p && typeof p.timestamp === 'number' && p.timestamp >= sinceTimestamp);
      }
      return history;
    } catch (err) {
      console.warn('Failed to retrieve location history:', err);
      return [];
    }
  }

  async clearHistory(hikerId?: string): Promise<void> {
    if (!this.isClient()) return;

    if (!hikerId) {
      resilientStorage.remove(LOCATION_HISTORY_KEY);
      return;
    }

    const allHistory = this.getAllHistoryMap();
    delete allHistory[hikerId];
    resilientStorage.writeJson(LOCATION_HISTORY_KEY, allHistory);
  }

  private getAllHistoryMap(): Record<string, LocationUpdate[]> {
    if (!this.isClient()) return {};
    return resilientStorage.readJson<Record<string, LocationUpdate[]>>(
      LOCATION_HISTORY_KEY,
      {},
      isHistoryMap
    );
  }
}
