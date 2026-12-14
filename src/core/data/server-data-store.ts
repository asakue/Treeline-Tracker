/**
 * @fileoverview Server Data Store — the single deep module for persisted server state.
 *
 * Replaces the previous process-memory `ServerDbService`, which lost every record on restart,
 * could not serve more than one instance and silently truncated collections to 500 entries.
 *
 * Rules implemented once, for every storage backend:
 * - stable pagination (`limit`/`offset` + `total`/`hasMore`) instead of silent truncation;
 * - deterministic ordering (`createdAt` desc, then id) so pages never overlap or skip;
 * - optimistic concurrency for groups and routes (`version` bump, `VERSION_CONFLICT` on stale
 *   writes) — the `version` field already travelled through the API but was never enforced;
 * - key hygiene for user-scoped maps (`__proto__`, `constructor`, … rejected) to rule out
 *   prototype pollution through client-controlled ids;
 * - explicit, user-facing domain errors carrying an HTTP status.
 */

import type { EmergencyEvent, Group, LocationUpdate, Route, RouteDifficulty } from '@/core/domain/types';
import {
  isValidLatitude,
  isValidLongitude,
  withNormalizedPositions,
} from '@/core/domain/member-position';
import type {
  ServerDataDocument,
  ServerDataDriver,
  UserProfileRecord,
} from './server-data-document';

export const DEFAULT_PAGE_LIMIT = 100;
export const MAX_PAGE_LIMIT = 500;

const SAFE_KEY_PATTERN = /^[A-Za-z0-9._:@-]{1,100}$/;
/**
 * Keys that are legal by the pattern but dangerous as object-map keys.
 * `profiles` and `locations` are keyed by client-influenced ids, so assigning to
 * `__proto__` / `constructor` / `prototype` would be prototype pollution.
 */
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_NAME_LENGTH = 200;
const MAX_TEXT_LENGTH = 4000;

export type ServerDataErrorCode =
  | 'NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'VALIDATION_ERROR'
  | 'INVALID_IDENTIFIER';

const ERROR_STATUS: Record<ServerDataErrorCode, number> = {
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  VALIDATION_ERROR: 400,
  INVALID_IDENTIFIER: 400,
};

export class ServerDataError extends Error {
  readonly code: ServerDataErrorCode;
  readonly status: number;

  constructor(code: ServerDataErrorCode, message: string) {
    super(message);
    this.name = 'ServerDataError';
    this.code = code;
    this.status = ERROR_STATUS[code];
  }
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface PageQuery {
  limit?: number;
  offset?: number;
}

export interface RouteListQuery extends PageQuery {
  includeArchived?: boolean;
}

export interface GroupInput {
  name: string;
  location: string;
  description?: string;
  distance?: string;
  difficulty?: RouteDifficulty;
  hikers?: Group['hikers'];
  routeId?: string;
  sharedKeyId?: string;
  adminId?: string;
  startDate?: string;
  leaderName?: string;
  safeRadiusMeters?: number;
}

export interface RouteInput {
  name: string;
  location: string;
  difficulty?: RouteDifficulty;
  distance?: string;
  time?: string;
  type?: string;
  altitude?: string;
  coordinates?: string;
  path?: [number, number][];
  isCustom?: boolean;
  isArchived?: boolean;
}

export interface EmergencyInput {
  senderId: string;
  senderName: string;
  type: EmergencyEvent['type'];
  message: string;
  location?: EmergencyEvent['location'];
  batteryLevel?: number;
}

export interface ProfilePatch {
  displayName?: string;
  email?: string;
  avatarUrl?: string;
  bio?: string;
  phone?: string;
  emergencyContact?: string;
  experienceLevel?: UserProfileRecord['experienceLevel'];
  privacyMode?: PrivacyModeValue;
  publicKey?: string;
  updatedAt?: number;
  /** Ignored by the store: roles are never user-editable through the profile. */
  role?: unknown;
}

type PrivacyModeValue = UserProfileRecord['privacyMode'];

export interface ServerDataStore {
  getProfile(userId: string): Promise<UserProfileRecord>;
  updateProfile(userId: string, patch: ProfilePatch): Promise<UserProfileRecord>;

  listGroups(query?: PageQuery): Promise<Page<Group>>;
  getGroup(id: string): Promise<Group | null>;
  createGroup(input: GroupInput): Promise<Group>;
  updateGroup(id: string, patch: Partial<GroupInput>, expectedVersion?: number): Promise<Group>;
  deleteGroup(id: string): Promise<boolean>;
  addMember(groupId: string, member: Group['hikers'][number]): Promise<Group>;
  removeMember(groupId: string, memberId: string): Promise<Group>;

  listRoutes(query?: RouteListQuery): Promise<Page<Route>>;
  getRoute(id: string): Promise<Route | null>;
  createRoute(input: RouteInput): Promise<Route>;
  updateRoute(id: string, patch: Partial<RouteInput>, expectedVersion?: number): Promise<Route>;
  deleteRoute(id: string): Promise<boolean>;

  upsertLocation(update: LocationUpdate): Promise<LocationUpdate>;
  listLocations(): Promise<Record<string, LocationUpdate>>;

  listEmergencies(query?: PageQuery): Promise<Page<EmergencyEvent>>;
  getEmergency(id: string): Promise<EmergencyEvent | null>;
  createEmergency(input: EmergencyInput): Promise<EmergencyEvent>;
  resolveEmergency(id: string, resolvedBy: string): Promise<EmergencyEvent>;

  /**
   * Personal data of one account, for a data-subject export request.
   * Returns only what belongs to that person, never other members' telemetry.
   */
  collectUserData(userId: string): Promise<{
    profile: UserProfileRecord | null;
    memberships: Array<{ groupId: string; groupName: string; memberId: string }>;
    location: LocationUpdate | null;
    emergencies: EmergencyEvent[];
  }>;

  /**
   * Removes the traces an account leaves in shared data: its profile, its membership entries and its
   * last known position. Groups, routes and other members stay intact — deleting one account must not
   * erase the expedition's history for everyone else.
   */
  purgeUserTraces(userId: string): Promise<{
    profileRemoved: boolean;
    membershipsRemoved: number;
    locationRemoved: boolean;
  }>;
}

function assertSafeKey(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new ServerDataError('INVALID_IDENTIFIER', `Некорректный идентификатор: ${label}`);
  }
  const candidate = value.trim();
  if (!SAFE_KEY_PATTERN.test(candidate) || RESERVED_KEYS.has(candidate.toLowerCase())) {
    throw new ServerDataError('INVALID_IDENTIFIER', `Некорректный идентификатор: ${label}`);
  }
  return candidate;
}

function clampText(value: unknown, maxLength = MAX_TEXT_LENGTH): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, maxLength).trim();
}

function normalizeLimit(limit: unknown): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return DEFAULT_PAGE_LIMIT;
  return Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.floor(limit)));
}

function normalizeOffset(offset: unknown): number {
  if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0) return 0;
  return Math.floor(offset);
}

function byCreatedAtDesc<T extends { createdAt?: number; updatedAt?: number; id: string }>(a: T, b: T): number {
  const left = a.createdAt ?? a.updatedAt ?? 0;
  const right = b.createdAt ?? b.updatedAt ?? 0;
  if (left !== right) return right - left;
  return a.id.localeCompare(b.id);
}

function paginate<T>(items: T[], query: PageQuery = {}): Page<T> {
  const limit = normalizeLimit(query.limit);
  const offset = normalizeOffset(query.offset);
  const slice = items.slice(offset, offset + limit);
  return {
    items: slice,
    total: items.length,
    limit,
    offset,
    hasMore: offset + slice.length < items.length,
  };
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function assertVersion(recordVersion: number, expectedVersion?: number): void {
  if (expectedVersion === undefined) return;
  if (recordVersion !== expectedVersion) {
    throw new ServerDataError(
      'VERSION_CONFLICT',
      `Запись изменена другим участником (версия ${recordVersion}, ожидалась ${expectedVersion}). Обновите данные и повторите.`
    );
  }
}

function findIndexById<T extends { id: string }>(items: T[], id: string): number {
  return items.findIndex((item) => item.id === id);
}

/**
 * Synthetic demo records must never reach the shared store: an operator could otherwise
 * mistake them for live participants. Enforced here (not only in the routes) so every
 * current and future caller inherits the guarantee.
 */
function assertNoSimulatedRecords(records: ReadonlyArray<{ source?: string }> | undefined): void {
  if (!records || records.length === 0) return;
  if (records.some((record) => record.source === 'simulated')) {
    throw new ServerDataError(
      'VALIDATION_ERROR',
      'Синтетические демонстрационные данные нельзя сохранить: отключите демо-режим'
    );
  }
}

/**
 * Members are stored with numeric coordinates. Legacy labels are converted once, and a record
 * whose numeric position is out of range is rejected instead of being silently stored.
 */
function normalizeMemberPositions(members: Group['hikers'] | undefined): Group['hikers'] | undefined {
  if (!members) return members;

  for (const member of members) {
    const hasLatitude = member.latitude !== undefined;
    const hasLongitude = member.longitude !== undefined;
    if (hasLatitude !== hasLongitude) {
      throw new ServerDataError(
        'VALIDATION_ERROR',
        `Участник ${member.id}: широта и долгота должны быть заданы вместе`
      );
    }
    if (
      (hasLatitude && !isValidLatitude(member.latitude)) ||
      (hasLongitude && !isValidLongitude(member.longitude))
    ) {
      throw new ServerDataError(
        'VALIDATION_ERROR',
        `Участник ${member.id}: координаты вне допустимого диапазона`
      );
    }
  }

  return withNormalizedPositions(members);
}

export function createServerDataStore(
  driver: ServerDataDriver,
  options: { now?: () => number; defaultSafeRadiusMeters?: number } = {}
): ServerDataStore {
  const now = options.now ?? (() => Date.now());
  const defaultSafeRadius = options.defaultSafeRadiusMeters ?? 500;

  return {
    async getProfile(userIdRaw) {
      const userId = assertSafeKey(userIdRaw, 'userId');
      return driver.mutate((document) => {
        const existing = document.profiles[userId];
        if (existing) return existing;

        const created: UserProfileRecord = {
          id: userId,
          userId,
          displayName: 'Мой профиль',
          email: '',
          avatarUrl: '',
          bio: '',
          phone: '',
          emergencyContact: '',
          experienceLevel: 'Beginner',
          privacyMode: 'NORMAL',
          updatedAt: now(),
        };
        document.profiles[userId] = created;
        return created;
      });
    },

    async updateProfile(userIdRaw, patch) {
      const userId = assertSafeKey(userIdRaw, 'userId');
      return driver.mutate((document) => {
        const base: UserProfileRecord =
          document.profiles[userId] ?? {
            id: userId,
            userId,
            displayName: 'Мой профиль',
            email: '',
            privacyMode: 'NORMAL',
            updatedAt: now(),
          };

        const updated: UserProfileRecord = {
          ...base,
          ...(clampText(patch.displayName, MAX_NAME_LENGTH) !== undefined
            ? { displayName: clampText(patch.displayName, MAX_NAME_LENGTH) as string }
            : {}),
          ...(clampText(patch.email, 254) !== undefined ? { email: clampText(patch.email, 254) as string } : {}),
          ...(clampText(patch.avatarUrl, 600_000) !== undefined
            ? { avatarUrl: clampText(patch.avatarUrl, 600_000) as string }
            : {}),
          ...(clampText(patch.bio, 500) !== undefined ? { bio: clampText(patch.bio, 500) as string } : {}),
          ...(clampText(patch.phone, 40) !== undefined ? { phone: clampText(patch.phone, 40) as string } : {}),
          ...(clampText(patch.emergencyContact, 120) !== undefined
            ? { emergencyContact: clampText(patch.emergencyContact, 120) as string }
            : {}),
          ...(patch.experienceLevel ? { experienceLevel: patch.experienceLevel } : {}),
          ...(patch.privacyMode ? { privacyMode: patch.privacyMode } : {}),
          ...(clampText(patch.publicKey, 200) !== undefined
            ? { publicKey: clampText(patch.publicKey, 200) as string }
            : {}),
          id: userId,
          userId,
          updatedAt: now(),
        };

        document.profiles[userId] = updated;
        return updated;
      });
    },

    async listGroups(query) {
      const document = await driver.read();
      const sorted = [...document.groups].sort(byCreatedAtDesc);
      return paginate(sorted, query);
    },

    async getGroup(idRaw) {
      const id = assertSafeKey(idRaw, 'groupId');
      const document = await driver.read();
      return document.groups.find((group) => group.id === id) ?? null;
    },

    async createGroup(input) {
      const name = clampText(input.name, MAX_NAME_LENGTH);
      const location = clampText(input.location, MAX_NAME_LENGTH);
      if (!name || !location) {
        throw new ServerDataError('VALIDATION_ERROR', 'Название и локация группы обязательны');
      }
      assertNoSimulatedRecords(input.hikers);
      const hikers = normalizeMemberPositions(input.hikers) ?? [];

      return driver.mutate((document) => {
        const timestamp = now();
        const group: Group = {
          id: newId('grp'),
          name,
          location,
          description: clampText(input.description),
          distance: clampText(input.distance, 40) ?? '0 км',
          difficulty: input.difficulty ?? 'Средне',
          hikers,
          routeId: input.routeId,
          sharedKeyId: input.sharedKeyId,
          adminId: input.adminId,
          startDate: input.startDate,
          leaderName: clampText(input.leaderName, MAX_NAME_LENGTH),
          safeRadiusMeters: input.safeRadiusMeters ?? defaultSafeRadius,
          createdAt: timestamp,
          updatedAt: timestamp,
          version: 1,
        };

        document.groups.push(group);
        return group;
      });
    },

    async updateGroup(idRaw, patch, expectedVersion) {
      const id = assertSafeKey(idRaw, 'groupId');
      assertNoSimulatedRecords(patch.hikers);
      const normalizedHikers = normalizeMemberPositions(patch.hikers);
      return driver.mutate((document) => {
        const index = findIndexById(document.groups, id);
        if (index === -1) throw new ServerDataError('NOT_FOUND', 'Группа не найдена');

        const current = document.groups[index];
        assertVersion(current.version ?? 1, expectedVersion);

        const updated: Group = {
          ...current,
          ...(clampText(patch.name, MAX_NAME_LENGTH) !== undefined
            ? { name: clampText(patch.name, MAX_NAME_LENGTH) as string }
            : {}),
          ...(clampText(patch.location, MAX_NAME_LENGTH) !== undefined
            ? { location: clampText(patch.location, MAX_NAME_LENGTH) as string }
            : {}),
          ...(patch.description !== undefined ? { description: clampText(patch.description) } : {}),
          ...(clampText(patch.distance, 40) !== undefined ? { distance: clampText(patch.distance, 40) as string } : {}),
          ...(patch.difficulty ? { difficulty: patch.difficulty } : {}),
          ...(normalizedHikers ? { hikers: normalizedHikers } : {}),
          ...(patch.routeId !== undefined ? { routeId: patch.routeId } : {}),
          ...(patch.sharedKeyId !== undefined ? { sharedKeyId: patch.sharedKeyId } : {}),
          ...(patch.startDate !== undefined ? { startDate: patch.startDate } : {}),
          ...(clampText(patch.leaderName, MAX_NAME_LENGTH) !== undefined
            ? { leaderName: clampText(patch.leaderName, MAX_NAME_LENGTH) as string }
            : {}),
          ...(typeof patch.safeRadiusMeters === 'number' ? { safeRadiusMeters: patch.safeRadiusMeters } : {}),
          id: current.id,
          adminId: current.adminId,
          createdAt: current.createdAt,
          version: (current.version ?? 1) + 1,
          updatedAt: now(),
        };

        document.groups[index] = updated;
        return updated;
      });
    },

    async deleteGroup(idRaw) {
      const id = assertSafeKey(idRaw, 'groupId');
      return driver.mutate((document) => {
        const before = document.groups.length;
        document.groups = document.groups.filter((group) => group.id !== id);
        return document.groups.length < before;
      });
    },

    async addMember(groupIdRaw, member) {
      const groupId = assertSafeKey(groupIdRaw, 'groupId');
      const memberId = assertSafeKey(member?.id, 'memberId');
      assertNoSimulatedRecords([member]);
      const normalizedMembers = normalizeMemberPositions([member])!;

      return driver.mutate((document) => {
        const index = findIndexById(document.groups, groupId);
        if (index === -1) throw new ServerDataError('NOT_FOUND', 'Группа не найдена');

        const current = document.groups[index];
        const hikers = current.hikers.filter((hiker) => hiker.id !== memberId);
        const updated: Group = {
          ...current,
          hikers: [...hikers, { ...normalizedMembers[0], id: memberId }],
          version: (current.version ?? 1) + 1,
          updatedAt: now(),
        };
        document.groups[index] = updated;
        return updated;
      });
    },

    async removeMember(groupIdRaw, memberIdRaw) {
      const groupId = assertSafeKey(groupIdRaw, 'groupId');
      const memberId = assertSafeKey(memberIdRaw, 'memberId');

      return driver.mutate((document) => {
        const index = findIndexById(document.groups, groupId);
        if (index === -1) throw new ServerDataError('NOT_FOUND', 'Группа не найдена');

        const current = document.groups[index];
        const updated: Group = {
          ...current,
          hikers: current.hikers.filter((hiker) => hiker.id !== memberId),
          version: (current.version ?? 1) + 1,
          updatedAt: now(),
        };
        document.groups[index] = updated;
        return updated;
      });
    },

    async listRoutes(query) {
      const document = await driver.read();
      const includeArchived = query?.includeArchived === true;
      const filtered = includeArchived ? document.routes : document.routes.filter((route) => !route.isArchived);
      return paginate([...filtered].sort(byCreatedAtDesc), query);
    },

    async getRoute(idRaw) {
      const id = assertSafeKey(idRaw, 'routeId');
      const document = await driver.read();
      return document.routes.find((route) => route.id === id) ?? null;
    },

    async createRoute(input) {
      const name = clampText(input.name, MAX_NAME_LENGTH);
      const location = clampText(input.location, MAX_NAME_LENGTH);
      if (!name || !location) {
        throw new ServerDataError('VALIDATION_ERROR', 'Название и локация маршрута обязательны');
      }

      return driver.mutate((document) => {
        const timestamp = now();
        const route: Route = {
          id: newId('route'),
          name,
          location,
          difficulty: input.difficulty ?? 'Средне',
          distance: clampText(input.distance, 40) ?? '0 км',
          time: clampText(input.time, 40) ?? '1 ч',
          type: clampText(input.type, 40) ?? 'Пеший',
          altitude: clampText(input.altitude, 40) ?? '0 м',
          coordinates: clampText(input.coordinates, 120) ?? '',
          path: input.path ?? [],
          isCustom: input.isCustom ?? true,
          isArchived: input.isArchived ?? false,
          createdAt: timestamp,
          updatedAt: timestamp,
          version: 1,
        };

        document.routes.push(route);
        return route;
      });
    },

    async updateRoute(idRaw, patch, expectedVersion) {
      const id = assertSafeKey(idRaw, 'routeId');
      return driver.mutate((document) => {
        const index = findIndexById(document.routes, id);
        if (index === -1) throw new ServerDataError('NOT_FOUND', 'Маршрут не найден');

        const current = document.routes[index];
        assertVersion(current.version ?? 1, expectedVersion);

        const archivingNow = patch.isArchived === true && current.isArchived !== true;
        const updated: Route = {
          ...current,
          ...(clampText(patch.name, MAX_NAME_LENGTH) !== undefined
            ? { name: clampText(patch.name, MAX_NAME_LENGTH) as string }
            : {}),
          ...(clampText(patch.location, MAX_NAME_LENGTH) !== undefined
            ? { location: clampText(patch.location, MAX_NAME_LENGTH) as string }
            : {}),
          ...(patch.difficulty ? { difficulty: patch.difficulty } : {}),
          ...(clampText(patch.distance, 40) !== undefined ? { distance: clampText(patch.distance, 40) as string } : {}),
          ...(clampText(patch.time, 40) !== undefined ? { time: clampText(patch.time, 40) as string } : {}),
          ...(clampText(patch.type, 40) !== undefined ? { type: clampText(patch.type, 40) as string } : {}),
          ...(clampText(patch.altitude, 40) !== undefined ? { altitude: clampText(patch.altitude, 40) as string } : {}),
          ...(clampText(patch.coordinates, 120) !== undefined
            ? { coordinates: clampText(patch.coordinates, 120) as string }
            : {}),
          ...(Array.isArray(patch.path) ? { path: patch.path } : {}),
          ...(typeof patch.isCustom === 'boolean' ? { isCustom: patch.isCustom } : {}),
          ...(typeof patch.isArchived === 'boolean' ? { isArchived: patch.isArchived } : {}),
          ...(archivingNow ? { archivedAt: now() } : {}),
          id: current.id,
          createdAt: current.createdAt,
          version: (current.version ?? 1) + 1,
          updatedAt: now(),
        };

        document.routes[index] = updated;
        return updated;
      });
    },

    async deleteRoute(idRaw) {
      const id = assertSafeKey(idRaw, 'routeId');
      return driver.mutate((document) => {
        const before = document.routes.length;
        document.routes = document.routes.filter((route) => route.id !== id);
        return document.routes.length < before;
      });
    },

    async upsertLocation(update) {
      const hikerId = assertSafeKey(update?.hikerId, 'hikerId');
      assertNoSimulatedRecords([update]);
      if (
        typeof update.latitude !== 'number' ||
        typeof update.longitude !== 'number' ||
        Math.abs(update.latitude) > 90 ||
        Math.abs(update.longitude) > 180
      ) {
        throw new ServerDataError('VALIDATION_ERROR', 'Некорректные координаты телеметрии');
      }

      return driver.mutate((document) => {
        const sanitized: LocationUpdate = {
          hikerId,
          timestamp: typeof update.timestamp === 'number' ? update.timestamp : now(),
          latitude: update.latitude,
          longitude: update.longitude,
          altitude: update.altitude,
          accuracy: update.accuracy,
          speed: update.speed,
          heading: update.heading,
          batteryLevel: update.batteryLevel,
          privacyMode: update.privacyMode ?? 'NORMAL',
          isEmergency: update.isEmergency,
        };
        document.locations[hikerId] = sanitized;
        return sanitized;
      });
    },

    async listLocations() {
      const document = await driver.read();
      return document.locations;
    },

    async collectUserData(userIdRaw) {
      const userId = assertSafeKey(userIdRaw, 'userId');
      const document = await driver.read();

      const memberships = document.groups.flatMap((group) =>
        (group.hikers ?? [])
          .filter((member) => member.id === userId)
          .map((member) => ({ groupId: group.id, groupName: group.name, memberId: member.id }))
      );

      return {
        profile: document.profiles[userId] ?? null,
        memberships,
        location: document.locations[userId] ?? null,
        emergencies: document.emergencies.filter((event) => event.senderId === userId),
      };
    },

    async purgeUserTraces(userIdRaw) {
      const userId = assertSafeKey(userIdRaw, 'userId');

      return driver.mutate((document) => {
        const profileRemoved = Boolean(document.profiles[userId]);
        delete document.profiles[userId];

        let membershipsRemoved = 0;
        for (const group of document.groups) {
          if (!Array.isArray(group.hikers)) continue;
          const before = group.hikers.length;
          group.hikers = group.hikers.filter((member) => member.id !== userId);
          membershipsRemoved += before - group.hikers.length;
        }

        const locationRemoved = Boolean(document.locations[userId]);
        delete document.locations[userId];

        return { profileRemoved, membershipsRemoved, locationRemoved };
      });
    },

    async listEmergencies(query) {
      const document = await driver.read();
      const sorted = [...document.emergencies].sort((a, b) => {
        if (a.timestamp !== b.timestamp) return b.timestamp - a.timestamp;
        return a.id.localeCompare(b.id);
      });
      return paginate(sorted, query);
    },

    async getEmergency(idRaw) {
      const id = assertSafeKey(idRaw, 'emergencyId');
      const document = await driver.read();
      return document.emergencies.find((event) => event.id === id) ?? null;
    },

    async createEmergency(input) {
      const senderId = assertSafeKey(input?.senderId, 'senderId');

      return driver.mutate((document) => {
        const event: EmergencyEvent = {
          id: newId('sos'),
          senderId,
          senderName: clampText(input.senderName, MAX_NAME_LENGTH) ?? 'Пользователь',
          timestamp: now(),
          location: input.location,
          type: input.type,
          message: clampText(input.message) ?? 'Экстренный вызов SOS',
          status: 'ACTIVE',
          batteryLevel: input.batteryLevel,
          acknowledgedBy: [],
        };

        document.emergencies.push(event);
        return event;
      });
    },

    async resolveEmergency(idRaw, resolvedBy) {
      const id = assertSafeKey(idRaw, 'emergencyId');

      return driver.mutate((document) => {
        const index = findIndexById(document.emergencies, id);
        if (index === -1) throw new ServerDataError('NOT_FOUND', 'Событие SOS не найдено');

        const event = document.emergencies[index];
        const resolver = clampText(resolvedBy, MAX_NAME_LENGTH) ?? 'Диспетчер';
        const acknowledgedBy = event.acknowledgedBy.includes(resolver)
          ? event.acknowledgedBy
          : [...event.acknowledgedBy, resolver];

        const updated: EmergencyEvent = { ...event, status: 'RESOLVED', acknowledgedBy };
        document.emergencies[index] = updated;
        return updated;
      });
    },
  };
}
