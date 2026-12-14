'use client';

import React, {
  createContext,
  useContext,
  useState,
  ReactNode,
  useCallback,
  useEffect,
  useRef,
} from 'react';
import { useGroups } from '@/entities/group';
import { useRoutes } from '@/entities/route';
import { Rbac } from '@/core/security/rbac-service';
import { AuditLogger } from '@/core/transport/audit-logger';
import { wireMeshTransport } from '@/infrastructure/mesh/wire-mesh';
import { resilientStorage } from '@/shared/lib/resilient-storage';
import { resilientFetch, safeParseJson } from '@/shared/lib/resilient-fetch';

export type View =
  | 'map'
  | 'tracker'
  | 'chat'
  | 'weather'
  | 'routes'
  | 'analytics'
  | 'search'
  | 'emergency'
  | 'profile'
  | 'about'
  | 'about-app';

type MapOverlay = {
  id: string;
  type: 'searchArea';
  polygon: [number, number][];
};

export interface AppUserProfile {
  displayName: string;
  email: string;
  avatarUrl: string;
  phone: string;
  emergencyContact: string;
  experienceLevel: 'Beginner' | 'Intermediate' | 'Advanced' | 'Expert';
  bio: string;
}

type AppContextType = {
  activeView: View;
  setActiveView: (view: View) => void;
  viewProps: Record<string, unknown>;
  setView: (view: View, props?: Record<string, unknown>) => void;
  activeGroupId?: string;
  setActiveGroupId: (id: string | undefined) => void;
  mapOverlays: MapOverlay[];
  setMapOverlays: React.Dispatch<React.SetStateAction<MapOverlay[]>>;
  addMapOverlay: (overlay: MapOverlay) => void;
  removeMapOverlay: (id: string) => void;
  groupsHook: ReturnType<typeof useGroups>;
  routesHook: ReturnType<typeof useRoutes>;
  drawingRoutePoints: [number, number][];
  setDrawingRoutePoints: React.Dispatch<React.SetStateAction<[number, number][]>>;
  addDrawingRoutePoint: (point: [number, number]) => void;
  clearDrawingRoutePoints: () => void;
  userProfile: AppUserProfile;
  setUserProfile: React.Dispatch<React.SetStateAction<AppUserProfile>>;
  updateUserProfile: (data: Partial<AppUserProfile>) => void;
};

const PROFILE_STORAGE_KEY = 'treeline_user_profile';
const AVATAR_STORAGE_KEY = 'treeline_user_avatar';
const PENDING_PROFILE_SYNC_KEY = 'treeline_pending_profile_sync';
const CHUNK_RELOAD_GUARD_KEY = 'treeline_chunk_reload_ts';

const defaultProfile: AppUserProfile = {
  displayName: '',
  email: '',
  avatarUrl: '',
  phone: '',
  emergencyContact: '',
  experienceLevel: 'Beginner',
  bio: '',
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isChunkLoadFailure(reason: unknown): boolean {
  const msg =
    typeof reason === 'string'
      ? reason
      : reason && typeof reason === 'object' && 'message' in reason
      ? String((reason as { message?: unknown }).message ?? '')
      : '';
  const name =
    reason && typeof reason === 'object' && 'name' in reason
      ? String((reason as { name?: unknown }).name ?? '')
      : '';
  return (
    name === 'ChunkLoadError' ||
    msg.includes('ChunkLoadError') ||
    msg.includes('Loading chunk') ||
    msg.includes('Failed to fetch dynamically imported module')
  );
}

function attemptSafeChunkReload(): void {
  if (typeof window === 'undefined') return;
  try {
    const lastReload = Number(window.sessionStorage?.getItem(CHUNK_RELOAD_GUARD_KEY) || '0');
    // Prevent reload loops: allow at most 1 automatic recovery reload per 30 seconds
    if (Date.now() - lastReload > 30_000) {
      window.sessionStorage?.setItem(CHUNK_RELOAD_GUARD_KEY, String(Date.now()));
      window.location.reload();
    }
  } catch {
    // ignore storage/reload restrictions
  }
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider = ({ children }: { children: ReactNode }) => {
  const [activeView, setActiveView] = useState<View>('map');
  const [viewProps, setViewProps] = useState<Record<string, unknown>>({});
  const [mapOverlays, setMapOverlays] = useState<MapOverlay[]>([]);

  const [userProfile, setUserProfile] = useState<AppUserProfile>(defaultProfile);
  const syncingProfileRef = useRef(false);

  // Demo participants are owned by `useGroups` (opt-in demo mode); nothing simulates data here.
  const groupsHook = useGroups();
  const routesHook = useRoutes();

  // Restore the signed server session (or open a guest one) and keep the access token fresh.
  // The role used by the UI comes from this verified session, never from local storage alone.
  useEffect(() => {
    let active = true;
    void Rbac.bootstrap().then(() => {
      if (!active) return;
    });

    const refreshTimer = setInterval(() => {
      void Rbac.refresh();
    }, 12 * 60 * 1000);

    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void Rbac.refresh();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      active = false;
      clearInterval(refreshTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const loadLocalProfile = useCallback(() => {
    const parsed = resilientStorage.readJson<Record<string, unknown> | null>(
      PROFILE_STORAGE_KEY,
      null,
      (v): v is Record<string, unknown> | null => v === null || isPlainRecord(v)
    );
    const savedAvatar = resilientStorage.get(AVATAR_STORAGE_KEY);

    if (parsed) {
      setUserProfile((prev) => ({
        ...prev,
        displayName: typeof parsed.displayName === 'string' ? parsed.displayName : prev.displayName,
        email: typeof parsed.email === 'string' ? parsed.email : prev.email,
        phone: typeof parsed.phone === 'string' ? parsed.phone : prev.phone,
        emergencyContact:
          typeof parsed.emergencyContact === 'string'
            ? parsed.emergencyContact
            : prev.emergencyContact,
        experienceLevel:
          parsed.experienceLevel === 'Beginner' ||
          parsed.experienceLevel === 'Intermediate' ||
          parsed.experienceLevel === 'Advanced' ||
          parsed.experienceLevel === 'Expert'
            ? parsed.experienceLevel
            : prev.experienceLevel,
        bio: typeof parsed.bio === 'string' ? parsed.bio : prev.bio,
        avatarUrl:
          savedAvatar ||
          (typeof parsed.avatarUrl === 'string' ? parsed.avatarUrl : '') ||
          prev.avatarUrl,
      }));
    } else if (savedAvatar) {
      setUserProfile((prev) => ({ ...prev, avatarUrl: savedAvatar }));
    }
  }, []);

  const flushPendingProfileSync = useCallback(async () => {
    if (typeof window === 'undefined' || syncingProfileRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const pending = resilientStorage.readJson<Partial<AppUserProfile> | null>(
      PENDING_PROFILE_SYNC_KEY,
      null,
      (v): v is Partial<AppUserProfile> | null => v === null || isPlainRecord(v)
    );
    if (!pending || Object.keys(pending).length === 0) return;

    syncingProfileRef.current = true;
    try {
      const res = await resilientFetch('/api/profile', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...Rbac.getAuthHeaders(),
        },
        body: JSON.stringify(pending),
        timeoutMs: 6000,
        retries: 1,
      });
      if (res.ok) {
        resilientStorage.remove(PENDING_PROFILE_SYNC_KEY);
      }
    } catch {
      // Keep pending sync queued for next online event
    } finally {
      syncingProfileRef.current = false;
    }
  }, []);

  // Load and sync user profile from resilient storage and API
  useEffect(() => {
    if (typeof window !== 'undefined') {
      loadLocalProfile();
      // Attaches the real LoRa/MQTT mesh link (no-op when the broker URL is not configured).
      wireMeshTransport();
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const headers = typeof window !== 'undefined' ? Rbac.getAuthHeaders() : {};

    resilientFetch('/api/profile', {
      headers,
      timeoutMs: 5000,
      retries: 1,
      signal: controller?.signal,
    })
      .then(async (res) => {
        if (!res.ok) return;
        const json = await safeParseJson<{ success?: boolean; data?: Partial<AppUserProfile> }>(
          res,
          {}
        );
        if (json.success && json.data && isPlainRecord(json.data)) {
          setUserProfile((prev) => ({
            ...prev,
            displayName: json.data?.displayName || prev.displayName,
            email: json.data?.email || prev.email,
            avatarUrl: json.data?.avatarUrl || prev.avatarUrl,
            phone: json.data?.phone || prev.phone,
            emergencyContact: json.data?.emergencyContact || prev.emergencyContact,
            experienceLevel: json.data?.experienceLevel || prev.experienceLevel,
            bio: json.data?.bio || prev.bio,
          }));
        }
      })
      .catch(() => {
        // Offline or cancelled -> local profile remains active
      });

    flushPendingProfileSync();

    return () => {
      controller?.abort();
    };
  }, [loadLocalProfile, flushPendingProfileSync]);

  // Global runtime fault tolerance: cross-tab sync, reconnect flush, and unhandled rejection guard
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === PROFILE_STORAGE_KEY || event.key === AVATAR_STORAGE_KEY) {
        loadLocalProfile();
      }
    };

    const handleOnline = () => {
      flushPendingProfileSync();
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const name =
        reason && typeof reason === 'object' && 'name' in reason
          ? String((reason as { name?: unknown }).name)
          : '';
      if (name === 'AbortError' || name === 'TimeoutError') {
        event.preventDefault();
        return;
      }

      if (isChunkLoadFailure(reason)) {
        event.preventDefault();
        AuditLogger.log(
          'TRANSPORT',
          '[ВОССТАНОВЛЕНИЕ] Обнаружен сбой загрузки модуля (ChunkLoadError) — выполняется безопасное обновление'
        );
        attemptSafeChunkReload();
        return;
      }

      const message =
        reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'Неизвестная асинхронная ошибка';
      AuditLogger.log('TRANSPORT', `[ЗАЩИТА] Перехвачена необработанная ошибка: ${message}`);
    };

    const handleWindowError = (event: ErrorEvent) => {
      const msg = event.message || '';
      if (msg.includes('ResizeObserver loop')) {
        return;
      }
      if (isChunkLoadFailure(event.error || msg)) {
        AuditLogger.log(
          'TRANSPORT',
          '[ВОССТАНОВЛЕНИЕ] Сбой загрузки ресурса интерфейса — перезагрузка модуля'
        );
        attemptSafeChunkReload();
      }
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('online', handleOnline);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    window.addEventListener('error', handleWindowError);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
      window.removeEventListener('error', handleWindowError);
    };
  }, [loadLocalProfile, flushPendingProfileSync]);

  const updateUserProfile = useCallback((data: Partial<AppUserProfile>) => {
    setUserProfile((prev) => {
      const updated = { ...prev, ...data };
      if (typeof window !== 'undefined') {
        const { avatarUrl, ...profileWithoutAvatar } = updated;
        resilientStorage.writeJson(PROFILE_STORAGE_KEY, profileWithoutAvatar);
        if (avatarUrl) {
          resilientStorage.set(AVATAR_STORAGE_KEY, avatarUrl);
        } else {
          resilientStorage.remove(AVATAR_STORAGE_KEY);
        }
      }
      return updated;
    });

    const queuePendingSync = () => {
      const existing = resilientStorage.readJson<Partial<AppUserProfile>>(
        PENDING_PROFILE_SYNC_KEY,
        {},
        (v): v is Partial<AppUserProfile> => isPlainRecord(v)
      );
      resilientStorage.writeJson(PENDING_PROFILE_SYNC_KEY, { ...existing, ...data });
    };

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      queuePendingSync();
      return;
    }

    const headers = {
      'Content-Type': 'application/json',
      ...(typeof window !== 'undefined' ? Rbac.getAuthHeaders() : {}),
    };

    resilientFetch('/api/profile', {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
      timeoutMs: 6000,
      retries: 1,
    })
      .then((res) => {
        if (!res.ok && res.status >= 500) {
          queuePendingSync();
        }
      })
      .catch(() => {
        queuePendingSync();
      });
  }, []);

  const [activeGroupId, setActiveGroupIdState] = useState<string | undefined>();
  const [drawingRoutePoints, setDrawingRoutePoints] = useState<[number, number][]>([]);

  useEffect(() => {
    if (groupsHook.isLoaded && !activeGroupId && groupsHook.groups.length > 0) {
      setActiveGroupIdState(groupsHook.groups[0].id);
    }
  }, [groupsHook.isLoaded, groupsHook.groups, activeGroupId]);

  const setView = (view: View, props: Record<string, unknown> = {}) => {
    setActiveView(view);
    setViewProps(props);
    if (props.groupId) {
      setActiveGroupIdState(props.groupId as string);
    }
  };

  const setActiveGroupId = (id: string | undefined) => {
    setActiveGroupIdState(id);
  };

  const addMapOverlay = (overlay: MapOverlay) => {
    setMapOverlays((overlays) => [...overlays.filter((o) => o.id !== overlay.id), overlay]);
  };

  const removeMapOverlay = (id: string) => {
    setMapOverlays((overlays) => overlays.filter((o) => o.id !== id));
  };

  const addDrawingRoutePoint = (point: [number, number]) => {
    setDrawingRoutePoints((points) => [...points, point]);
  };

  const clearDrawingRoutePoints = () => {
    setDrawingRoutePoints([]);
  };

  const contextValue = {
    activeView,
    setActiveView,
    viewProps,
    setView,
    activeGroupId,
    setActiveGroupId,
    mapOverlays,
    setMapOverlays,
    addMapOverlay,
    removeMapOverlay,
    groupsHook,
    routesHook,
    drawingRoutePoints,
    setDrawingRoutePoints,
    addDrawingRoutePoint,
    clearDrawingRoutePoints,
    userProfile,
    setUserProfile,
    updateUserProfile,
  };

  return <AppContext.Provider value={contextValue}>{children}</AppContext.Provider>;
};

export const useAppContext = () => {
  const context = useContext(AppContext);
  if (context === undefined) {
    throw new Error('useAppContext must be used within an AppProvider');
  }
  return context;
};
