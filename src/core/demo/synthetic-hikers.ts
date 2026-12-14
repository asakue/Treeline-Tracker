/**
 * @fileoverview Synthetic participants for demo mode
 *
 * Numeric coordinates are the source of truth (`lastLocation`); the human-readable `coords`
 * string is derived from them. This keeps the demo generator free of the fragile
 * "parse a formatted coordinate string with a regex" pattern the previous simulation used.
 *
 * Everything produced here carries `source: 'simulated'`, so it is impossible to confuse it
 * with live telemetry or to persist it (the API rejects simulated records).
 */

import type { Group, Member, MemberStatus, PrivacyMode } from '@/core/domain/types';
import { formatCoordinates } from '@/core/domain/geo';

/**
 * Synthetic participants are plain domain `Member` records on purpose: the demo generator lives
 * in `core` and must not depend on the `entities` layer (that would create a module cycle).
 */
type SyntheticHiker = Member & { privacyMode?: PrivacyMode };

export interface SyntheticSeed {
  id: string;
  name: string;
  role: NonNullable<Member['role']>;
  status: MemberStatus;
  battery: number;
  latitude: number;
  longitude: number;
  accuracy: number;
}

/** Elbrus area: fixed, plausible starting positions for a reproducible demo. */
export const SYNTHETIC_SEEDS: readonly SyntheticSeed[] = [
  { id: 'sim-lead', name: 'Инструктор (демо)', role: 'GUIDE', status: 'На тропе', battery: 92, latitude: 43.3499, longitude: 42.4453, accuracy: 6 },
  { id: 'sim-1', name: 'Участник 1 (демо)', role: 'MEMBER', status: 'На тропе', battery: 78, latitude: 43.3487, longitude: 42.4471, accuracy: 8 },
  { id: 'sim-2', name: 'Участник 2 (демо)', role: 'MEMBER', status: 'На тропе', battery: 64, latitude: 43.3505, longitude: 42.4438, accuracy: 10 },
  { id: 'sim-3', name: 'Медик (демо)', role: 'MEDIC', status: 'В лагере', battery: 51, latitude: 43.3472, longitude: 42.4492, accuracy: 12 },
  { id: 'sim-4', name: 'Замыкающий (демо)', role: 'MEMBER', status: 'Оффлайн', battery: 27, latitude: 43.3461, longitude: 42.4507, accuracy: 18 },
];

/** Maximum per-step drift (~11 m) so the demo never teleports across the map. */
export const MAX_STEP_DEGREES = 0.0001;
/** Percentage points lost per simulation step. */
export const BATTERY_DRAIN_PER_STEP = 0.05;

export const PRIVACY_MODE: PrivacyMode = 'NORMAL';

/** Decimal places kept for synthetic positions (~0.1 m) — the canonical formatter handles the rest. */
export const DEMO_COORDINATE_PRECISION = 6;

type RandomSource = () => number;

/** Human-readable "updated N ago" label used by the participant lists. */
export function formatTimeAgo(timestamp: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 5) return 'только что';
  if (seconds < 60) return `${seconds} с назад`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.floor(minutes / 60);
  return `${hours} ч назад`;
}

function toHiker(seed: SyntheticSeed, timestamp: number): SyntheticHiker {
  return {
    id: seed.id,
    name: seed.name,
    avatar: '',
    role: seed.role,
    status: seed.status,
    battery: seed.battery,
    latitude: seed.latitude,
    longitude: seed.longitude,
    coords: formatCoordinates(seed.latitude, seed.longitude, DEMO_COORDINATE_PRECISION),
    lastUpdate: formatTimeAgo(timestamp, timestamp),
    lastUpdateTimestamp: timestamp,
    privacyMode: PRIVACY_MODE,
    source: 'simulated',
    lastLocation: {
      hikerId: seed.id,
      timestamp,
      latitude: seed.latitude,
      longitude: seed.longitude,
      accuracy: seed.accuracy,
      batteryLevel: seed.battery,
      privacyMode: PRIVACY_MODE,
      source: 'simulated',
    },
  };
}

/** Builds the synthetic participant set for the current moment. */
export function createSyntheticHikers(now: number = Date.now()): SyntheticHiker[] {
  return SYNTHETIC_SEEDS.map((seed) => toHiker(seed, now));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Advances one simulation step: bounded random drift, battery drain with a floor of zero and
 * a refreshed timestamp. Unknown records are passed through untouched, and a record without
 * numeric coordinates is left in place instead of being re-parsed from its label.
 */
export function advanceSyntheticHikers(
  hikers: readonly SyntheticHiker[],
  options: {
    now?: number;
    random?: RandomSource;
    maxStepDegrees?: number;
    batteryDrain?: number;
  } = {}
): SyntheticHiker[] {
  const now = options.now ?? Date.now();
  const random = options.random ?? Math.random;
  const maxStep = options.maxStepDegrees ?? MAX_STEP_DEGREES;
  const drain = options.batteryDrain ?? BATTERY_DRAIN_PER_STEP;

  return hikers.map((hiker) => {
    const previous = hiker.lastLocation;
    const battery = clamp(Number((hiker.battery - drain).toFixed(2)), 0, 100);

    if (!previous) {
      return {
        ...hiker,
        battery,
        lastUpdate: formatTimeAgo(now, now),
        lastUpdateTimestamp: now,
      };
    }

    const latitude = Number(
      clamp(previous.latitude + (random() - 0.5) * maxStep, -90, 90).toFixed(7)
    );
    const longitude = Number(
      clamp(previous.longitude + (random() - 0.5) * maxStep, -180, 180).toFixed(7)
    );

    return {
      ...hiker,
      battery,
      latitude,
      longitude,
      coords: formatCoordinates(latitude, longitude, DEMO_COORDINATE_PRECISION),
      lastUpdate: formatTimeAgo(now, now),
      lastUpdateTimestamp: now,
      lastLocation: {
        ...previous,
        timestamp: now,
        latitude,
        longitude,
        batteryLevel: battery,
        source: 'simulated',
      },
    };
  });
}

/** A demo group wrapper so the map, tracker and analytics show the synthetic participants. */
export function createSyntheticGroup(hikers: readonly Member[], now: number = Date.now()): Group {
  return {
    id: 'grp_demo',
    name: 'Демо-группа (синтетические данные)',
    location: 'Приэльбрусье (демо)',
    distance: '4.2 км',
    difficulty: 'Средне',
    hikers: [...hikers],
    createdAt: now,
    updatedAt: now,
    version: 1,
    safeRadiusMeters: 500,
    leaderName: 'Инструктор (демо)',
    source: 'simulated',
  };
}

