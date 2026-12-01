/**
 * @fileoverview Resilient Client Storage Layer
 * Handles Safari/iframe Private Mode (SecurityError -> in-memory fallback),
 * QuotaExceededError (priority-based eviction that preserves critical SOS/user data),
 * and corrupted JSON quarantine so bad local data never crashes the app.
 */

const memoryFallbackStore = new Map<string, string>();

/**
 * Low-priority cache keys that can be safely trimmed or evicted under storage pressure.
 * Critical keys (SOS events, offline sync queue, user profile, groups, routes, Ed25519 keys)
 * are NEVER in this list.
 */
export const LOW_PRIORITY_CACHE_KEYS = [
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

export interface StorageWriteResult {
  ok: boolean;
  usedFallback: boolean;
  evictedKeys: string[];
}

export function isQuotaExceededError(err: unknown): boolean {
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

/**
 * Frees space by removing non-critical caches and trimming verbose location history.
 * Never removes critical keys or the target key being written.
 */
export function evictLowPriorityStorage(excludeKey?: string): string[] {
  const storage = getNativeLocalStorage();
  if (!storage) return [];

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

  // Trim GPS breadcrumb history if it is bulky (keep latest 100 points per hiker)
  if (excludeKey !== 'hiker_location_history') {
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
          evicted.push('hiker_location_history:trimmed');
        }
      }
    } catch {
      // ignore trim failure
    }
  }

  // Trim dedup packet ID cache to last 100 entries
  if (excludeKey !== 'treeline_dedup_packet_ids') {
    try {
      const rawDedup = storage.getItem('treeline_dedup_packet_ids');
      if (rawDedup && rawDedup.length > 5_000) {
        const parsed = JSON.parse(rawDedup);
        if (Array.isArray(parsed)) {
          storage.setItem('treeline_dedup_packet_ids', JSON.stringify(parsed.slice(-100)));
          evicted.push('treeline_dedup_packet_ids:trimmed');
        }
      }
    } catch {
      // ignore trim failure
    }
  }

  return evicted;
}

/**
 * Safely reads a string value from localStorage with automatic in-memory fallback.
 */
export function safeStorageGet(key: string): string | null {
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

/**
 * Safely writes a string value to localStorage.
 * Recovers from QuotaExceededError by evicting low-priority caches and retrying.
 * Falls back to in-memory storage if localStorage is blocked or completely full.
 */
export function safeStorageSet(key: string, value: string): StorageWriteResult {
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
        // Still out of quota -> keep alive in memory fallback for active session
        memoryFallbackStore.set(key, value);
        return { ok: false, usedFallback: true, evictedKeys };
      }
    }

    // SecurityError / Private Mode -> keep alive in memory fallback
    memoryFallbackStore.set(key, value);
    return { ok: true, usedFallback: true, evictedKeys: [] };
  }
}

/**
 * Safely removes a key from localStorage and in-memory fallback.
 */
export function safeStorageRemove(key: string): void {
  memoryFallbackStore.delete(key);
  const storage = getNativeLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // ignore storage removal errors
  }
}

/**
 * Safely parses JSON from storage with optional runtime shape validation.
 * Quarantines/removes corrupted entries so future reads don't keep failing.
 */
export function safeStorageReadJson<T>(
  key: string,
  fallback: T,
  validator?: (value: unknown) => value is T
): T {
  const raw = safeStorageGet(key);
  if (raw === null || raw === '') return fallback;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (validator) {
      if (validator(parsed)) {
        return parsed;
      }
      // Invalid shape -> quarantine corrupt key unless protected
      if (!PROTECTED_CRITICAL_KEYS.has(key)) {
        safeStorageRemove(key);
      }
      return fallback;
    }
    return (parsed ?? fallback) as T;
  } catch {
    // Corrupted JSON -> clear broken value so subsequent writes work cleanly
    safeStorageRemove(key);
    return fallback;
  }
}

/**
 * Safely serializes and persists JSON data.
 */
export function safeStorageWriteJson<T>(key: string, data: T): StorageWriteResult {
  try {
    const serialized = JSON.stringify(data);
    return safeStorageSet(key, serialized);
  } catch {
    return { ok: false, usedFallback: false, evictedKeys: [] };
  }
}

/**
 * Clears non-critical UI caches during Safe Mode recovery without losing
 * user routes, groups, SOS events, offline queue, or cryptographic keys.
 */
export function clearNonCriticalUiCaches(): string[] {
  const cleared = evictLowPriorityStorage();
  const extraCacheKeys = [
    'treeline_privacy_mode',
    'treeline_low_battery_push_enabled',
    'treeline_last_weather_city',
  ];
  for (const key of extraCacheKeys) {
    safeStorageRemove(key);
    cleared.push(key);
  }
  return cleared;
}

/**
 * Clears in-memory fallback store (useful for test isolation).
 */
export function resetMemoryFallbackStorage(): void {
  memoryFallbackStore.clear();
}
