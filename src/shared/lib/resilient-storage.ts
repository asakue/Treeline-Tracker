/**
 * @fileoverview Resilient Client Storage Facade
 * Handles Safari/iframe Private Mode (SecurityError -> in-memory fallback),
 * QuotaExceededError (priority-based eviction that preserves critical SOS/user data),
 * and corrupted JSON quarantine so bad local data never crashes the app.
 */

const memoryFallbackStore = new Map<string, string>();

const LOW_PRIORITY_CACHE_KEYS = [
  'treeline_weather_cache_v1',
  'treeline_offline_map_meta',
  'treeline_battery_drain_history',
  'treeline_sync_queue_volume_history',
] as const;

const PROTECTED_CRITICAL_KEYS = new Set<string>([
  'treeline_offline_packet_queue',
  'hiker_emergency_events',
  'treeline_user_profile',
  'treeline_ed25519_identity',
  'treeline_rbac_session',
  'hiker_groups_data',
  'hiker_routes_data',
]);

const EXTRA_UI_CACHE_KEYS = [
  'treeline_privacy_mode',
  'treeline_low_battery_push_enabled',
  'treeline_last_weather_city',
] as const;

export interface StorageWriteResult {
  ok: boolean;
  usedFallback: boolean;
  evictedKeys: string[];
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  );
}

function getNativeLocalStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    const storage = window.localStorage;
    if (!storage || typeof storage.getItem !== 'function') return null;
    return storage;
  } catch {
    return null;
  }
}

function removeLowPriorityKeys(storage: Storage, excludeKey?: string): string[] {
  const evicted: string[] = [];
  for (const key of LOW_PRIORITY_CACHE_KEYS) {
    if (key === excludeKey || PROTECTED_CRITICAL_KEYS.has(key)) continue;
    try {
      if (storage.getItem(key) !== null) {
        storage.removeItem(key);
        evicted.push(key);
      }
    } catch {
      // ignore individual removal errors
    }
  }
  return evicted;
}

function trimLocationHistoryCache(storage: Storage, excludeKey?: string): string | null {
  if (excludeKey === 'hiker_location_history') return null;
  try {
    const rawHistory = storage.getItem('hiker_location_history');
    if (rawHistory && rawHistory.length > 20_000) {
      const parsed = JSON.parse(rawHistory);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const trimmed: Record<string, unknown[]> = {};
        for (const [hikerId, points] of Object.entries(parsed)) {
          if (Array.isArray(points)) {
            trimmed[hikerId] = points.slice(-100);
          }
        }
        storage.setItem('hiker_location_history', JSON.stringify(trimmed));
        return 'hiker_location_history:trimmed';
      }
    }
  } catch {
    // ignore trim failure
  }
  return null;
}

function trimDedupPacketCache(storage: Storage, excludeKey?: string): string | null {
  if (excludeKey === 'treeline_dedup_packet_ids') return null;
  try {
    const rawDedup = storage.getItem('treeline_dedup_packet_ids');
    if (rawDedup && rawDedup.length > 5_000) {
      const parsed = JSON.parse(rawDedup);
      if (Array.isArray(parsed)) {
        storage.setItem('treeline_dedup_packet_ids', JSON.stringify(parsed.slice(-100)));
        return 'treeline_dedup_packet_ids:trimmed';
      }
    }
  } catch {
    // ignore trim failure
  }
  return null;
}

function evictLowPriorityStorage(excludeKey?: string): string[] {
  const storage = getNativeLocalStorage();
  if (!storage) return [];

  const evicted = removeLowPriorityKeys(storage, excludeKey);
  const trimmedHistory = trimLocationHistoryCache(storage, excludeKey);
  if (trimmedHistory) evicted.push(trimmedHistory);
  const trimmedDedup = trimDedupPacketCache(storage, excludeKey);
  if (trimmedDedup) evicted.push(trimmedDedup);

  return evicted;
}

function get(key: string): string | null {
  const storage = getNativeLocalStorage();
  if (storage) {
    try {
      const val = storage.getItem(key);
      if (val !== null) return val;
    } catch {
      // fall through to memory fallback
    }
  }
  return memoryFallbackStore.has(key) ? memoryFallbackStore.get(key)! : null;
}

function set(key: string, value: string): StorageWriteResult {
  const storage = getNativeLocalStorage();
  if (!storage) {
    memoryFallbackStore.set(key, value);
    return { ok: true, usedFallback: true, evictedKeys: [] };
  }

  try {
    storage.setItem(key, value);
    memoryFallbackStore.delete(key);
    return { ok: true, usedFallback: false, evictedKeys: [] };
  } catch (err) {
    if (isQuotaExceededError(err)) {
      const evictedKeys = evictLowPriorityStorage(key);
      try {
        storage.setItem(key, value);
        memoryFallbackStore.delete(key);
        return { ok: true, usedFallback: false, evictedKeys };
      } catch {
        memoryFallbackStore.set(key, value);
        return { ok: false, usedFallback: true, evictedKeys };
      }
    }

    memoryFallbackStore.set(key, value);
    return { ok: true, usedFallback: true, evictedKeys: [] };
  }
}

function remove(key: string): void {
  memoryFallbackStore.delete(key);
  const storage = getNativeLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // ignore storage removal errors
  }
}

function readJson<T>(
  key: string,
  fallback: T,
  validator?: (value: unknown) => value is T
): T {
  const raw = get(key);
  if (raw === null || raw === '') return fallback;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (validator) {
      if (validator(parsed)) {
        return parsed;
      }
      if (!PROTECTED_CRITICAL_KEYS.has(key)) {
        remove(key);
      }
      return fallback;
    }
    return (parsed ?? fallback) as T;
  } catch {
    remove(key);
    return fallback;
  }
}

function writeJson<T>(key: string, data: T): StorageWriteResult {
  try {
    const serialized = JSON.stringify(data);
    return set(key, serialized);
  } catch {
    return { ok: false, usedFallback: false, evictedKeys: [] };
  }
}

function clearNonCriticalUiCaches(): string[] {
  const cleared = evictLowPriorityStorage();
  for (const key of EXTRA_UI_CACHE_KEYS) {
    remove(key);
    cleared.push(key);
  }
  return cleared;
}

function resetMemoryFallback(): void {
  memoryFallbackStore.clear();
}

export const resilientStorage = {
  get,
  set,
  remove,
  readJson,
  writeJson,
  clearNonCriticalUiCaches,
  resetMemoryFallback,
};
