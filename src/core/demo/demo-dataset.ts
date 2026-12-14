/**
 * @fileoverview Demonstration dataset (routes, groups, participants) for demo mode.
 *
 * The analytics report used to "seed" sample data by writing it into the real repositories from a
 * button in the UI: three groups and twelve participants then lived in the shared store, looking
 * exactly like real expedition records (audit item P1-6).
 *
 * This module is the single, honest source of synthetic records:
 * - everything is tagged `source: 'simulated'`, so the store and the API reject it;
 * - phone numbers are obviously fake (`+7 (900) 000-00-XX`);
 * - ids are stable (`demo-*`) and never collide with real records;
 * - nothing is persisted — demo mode renders this dataset in memory only.
 */

import { formatCoordinates } from '@/core/domain/geo';
import type { Group, Member, MemberStatus, Route, RouteDifficulty } from '@/core/domain/types';

/** Prefix that marks every synthetic identifier. */
export const DEMO_ID_PREFIX = 'demo-';

export interface DemoDataset {
  groups: Group[];
  routes: Route[];
}

interface ParticipantSeed {
  id: string;
  name: string;
  role: NonNullable<Member['role']>;
  status: MemberStatus;
  battery: number;
  latitude: number;
  longitude: number;
  phone: string;
}

/** Obviously fake contact numbers — never real people, never real lines. */
function demoPhone(index: number): string {
  return `+7 (900) 000-00-${String(index).padStart(2, '0')}`;
}

const PARTICIPANTS: ParticipantSeed[] = [
  { id: 'demo-h1', name: 'Алексей Смирнов (демо)', role: 'LEADER', status: 'В лагере', battery: 95, latitude: 43.2985, longitude: 42.456, phone: demoPhone(1) },
  { id: 'demo-h2', name: 'Елена Кузнецова (демо)', role: 'MEDIC', status: 'В лагере', battery: 88, latitude: 43.2984, longitude: 42.4561, phone: demoPhone(2) },
  { id: 'demo-h3', name: 'Дмитрий Орлов (демо)', role: 'GUIDE', status: 'На тропе', battery: 76, latitude: 43.2982, longitude: 42.4559, phone: demoPhone(3) },
  { id: 'demo-h4', name: 'Анна Ветрова (демо)', role: 'MEMBER', status: 'На тропе', battery: 63, latitude: 43.2986, longitude: 42.4562, phone: demoPhone(4) },
  { id: 'demo-h5', name: 'Игорь Белов (демо)', role: 'MEMBER', status: 'Оффлайн', battery: 41, latitude: 43.2983, longitude: 42.456, phone: demoPhone(5) },
  { id: 'demo-h6', name: 'Мария Лебедева (демо)', role: 'LEADER', status: 'В лагере', battery: 91, latitude: 43.2031, longitude: 42.7915, phone: demoPhone(6) },
  { id: 'demo-h7', name: 'Пётр Савельев (демо)', role: 'MEMBER', status: 'На тропе', battery: 72, latitude: 43.203, longitude: 42.7916, phone: demoPhone(7) },
  { id: 'demo-h8', name: 'Ольга Титова (демо)', role: 'MEDIC', status: 'На тропе', battery: 58, latitude: 43.2032, longitude: 42.7914, phone: demoPhone(8) },
  { id: 'demo-h9', name: 'Сергей Дьяков (демо)', role: 'MEMBER', status: 'На тропе', battery: 84, latitude: 43.2033, longitude: 42.7917, phone: demoPhone(9) },
  { id: 'demo-h10', name: 'Наталья Егорова (демо)', role: 'GUIDE', status: 'На тропе', battery: 67, latitude: 43.3241, longitude: 42.6712, phone: demoPhone(10) },
  { id: 'demo-h11', name: 'Артём Гончаров (демо)', role: 'MEMBER', status: 'На тропе', battery: 79, latitude: 43.324, longitude: 42.6713, phone: demoPhone(11) },
  { id: 'demo-h12', name: 'Павел Соколов (демо)', role: 'MEMBER', status: 'На тропе', battery: 85, latitude: 43.3242, longitude: 42.6711, phone: demoPhone(12) },
];

const DAY_MS = 24 * 60 * 60 * 1000;

function toMember(seed: ParticipantSeed, now: number, minutesAgo: number): Member {
  const timestamp = now - minutesAgo * 60 * 1000;
  return {
    id: seed.id,
    name: seed.name,
    avatar: '',
    role: seed.role,
    status: seed.status,
    battery: seed.battery,
    latitude: seed.latitude,
    longitude: seed.longitude,
    coords: formatCoordinates(seed.latitude, seed.longitude),
    lastLocation: {
      hikerId: seed.id,
      timestamp,
      latitude: seed.latitude,
      longitude: seed.longitude,
      accuracy: 8,
      batteryLevel: seed.battery,
      privacyMode: 'NORMAL',
      source: 'simulated',
    },
    lastUpdate: minutesAgo < 60 ? `${minutesAgo} мин назад` : `${Math.round(minutesAgo / 60)} ч назад`,
    lastUpdateTimestamp: timestamp,
    phone: seed.phone,
    emergencyContact: 'Демо-контакт (+7 900 000-00-99)',
    privacyMode: 'NORMAL',
    source: 'simulated',
  };
}

interface RouteSeed {
  id: string;
  name: string;
  location: string;
  difficulty: RouteDifficulty;
  distanceKm: number;
  hours: string;
  altitude: string;
  path: [number, number][];
  daysAgo: number;
}

const ROUTES: RouteSeed[] = [
  {
    id: `${DEMO_ID_PREFIX}route-1`,
    name: 'Перевал Азау — Приют 11 (демо)',
    location: 'Кавказ, Приэльбрусье',
    difficulty: 'Сложно',
    distanceKm: 16.5,
    hours: '9 часов',
    altitude: '3800 м',
    path: [
      [43.27, 42.45],
      [43.29, 42.46],
      [43.31, 42.47],
      [43.35, 42.44],
    ],
    daysAgo: 14,
  },
  {
    id: `${DEMO_ID_PREFIX}route-2`,
    name: 'Ущелье Адыл-Су (демо)',
    location: 'Кавказ, Безенги',
    difficulty: 'Средне',
    distanceKm: 11.2,
    hours: '6 часов',
    altitude: '2380 м',
    path: [
      [43.23, 42.78],
      [43.21, 42.79],
      [43.19, 42.8],
    ],
    daysAgo: 45,
  },
  {
    id: `${DEMO_ID_PREFIX}route-3`,
    name: 'Тропа к озеру Сылтранкёль (демо)',
    location: 'Верховья р. Сылтрансу',
    difficulty: 'Легко',
    distanceKm: 8.5,
    hours: '4 часа',
    altitude: '3185 м',
    path: [
      [43.33, 42.66],
      [43.325, 42.67],
      [43.32, 42.68],
    ],
    daysAgo: 30,
  },
];

interface GroupSeed {
  id: string;
  name: string;
  location: string;
  difficulty: RouteDifficulty;
  distance: string;
  routeIndex: number;
  daysAgo: number;
  leaderName: string;
  memberIds: string[];
}

const GROUPS: GroupSeed[] = [
  {
    id: `${DEMO_ID_PREFIX}grp-1`,
    name: 'Горный дозор — экспедиция Азау (демо)',
    location: 'Кавказ, Приэльбрусье',
    difficulty: 'Сложно',
    distance: '16.5 км',
    routeIndex: 0,
    daysAgo: 14,
    leaderName: 'Алексей Смирнов (демо)',
    memberIds: ['demo-h1', 'demo-h2', 'demo-h3', 'demo-h4', 'demo-h5'],
  },
  {
    id: `${DEMO_ID_PREFIX}grp-2`,
    name: 'Разведка ущелья Адыл-Су (демо)',
    location: 'Кавказ, Безенги',
    difficulty: 'Средне',
    distance: '11.2 км',
    routeIndex: 1,
    daysAgo: 45,
    leaderName: 'Мария Лебедева (демо)',
    memberIds: ['demo-h6', 'demo-h7', 'demo-h8', 'demo-h9'],
  },
  {
    id: `${DEMO_ID_PREFIX}grp-3`,
    name: 'Выход к Сылтранкёль (демо)',
    location: 'Верховья р. Сылтрансу',
    difficulty: 'Легко',
    distance: '8.5 км',
    routeIndex: 2,
    daysAgo: 100,
    leaderName: 'Наталья Егорова (демо)',
    memberIds: ['demo-h10', 'demo-h11', 'demo-h12'],
  },
];

function toRoute(seed: RouteSeed, now: number): Route {
  const createdAt = now - seed.daysAgo * DAY_MS;
  const [firstLat, firstLon] = seed.path[0];
  return {
    id: seed.id,
    name: seed.name,
    location: seed.location,
    difficulty: seed.difficulty,
    distance: `${seed.distanceKm} км`,
    time: seed.hours,
    type: 'Пеший маршрут (демо)',
    altitude: seed.altitude,
    coordinates: formatCoordinates(firstLat, firstLon),
    path: seed.path,
    isCustom: false,
    isArchived: false,
    createdAt,
    updatedAt: createdAt,
    version: 1,
  };
}

function toGroup(seed: GroupSeed, now: number, routes: Route[]): Group {
  const createdAt = now - seed.daysAgo * DAY_MS;
  const members = seed.memberIds
    .map((id) => PARTICIPANTS.find((participant) => participant.id === id))
    .filter((participant): participant is ParticipantSeed => participant !== undefined)
    .map((participant) => toMember(participant, now, seed.daysAgo * 24 * 60));

  return {
    id: seed.id,
    name: seed.name,
    location: seed.location,
    distance: seed.distance,
    difficulty: seed.difficulty,
    hikers: members,
    routeId: routes[seed.routeIndex]?.id,
    createdAt,
    updatedAt: createdAt,
    startDate: new Date(createdAt).toISOString().slice(0, 10),
    leaderName: seed.leaderName,
    safeRadiusMeters: 500,
    version: 1,
    source: 'simulated',
  };
}

/**
 * Builds the synthetic demonstration dataset. Pure: same `now` produces the same data, and the
 * module keeps no state. Every record is marked `source: 'simulated'`.
 */
export function createDemoDataset(now: number = Date.now()): DemoDataset {
  const routes = ROUTES.map((seed) => toRoute(seed, now));
  const groups = GROUPS.map((seed) => toGroup(seed, now, routes));
  return { groups, routes };
}

/** Convenience for callers that only need the demonstration groups. */
export function createDemoGroups(now: number = Date.now()): Group[] {
  return createDemoDataset(now).groups;
}

/** Convenience for callers that only need the demonstration routes. */
export function createDemoRoutes(now: number = Date.now()): Route[] {
  return createDemoDataset(now).routes;
}

/** True when an id belongs to the demonstration dataset. */
export function isDemoId(id: string): boolean {
  return id.startsWith(DEMO_ID_PREFIX);
}
