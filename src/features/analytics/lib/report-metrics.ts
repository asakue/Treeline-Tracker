/**
 * @fileoverview Pure helpers of the analytics report.
 *
 * They used to live inside a 1 500-line view component, which made them untestable and forced the
 * view to re-render whenever they changed. They are defensive by design: every function accepts
 * untrusted input and returns a safe value instead of throwing (audit item P2, monolith split).
 */

import type { Group, RouteDifficulty } from '@/core/domain/types';

const MAX_TEXT_LENGTH = 250;
const MAX_DISTANCE_KM = 9999;
const CONTROL_CHARACTERS = /[\x00-\x1F\x7F]/g;

/** Trims, strips control characters and truncates for display. */
export function sanitizeText(value?: unknown, fallback = '—'): string {
  if (typeof value !== 'string' && typeof value !== 'number') return fallback;
  const text = String(value).trim();
  if (!text) return fallback;
  return text.replace(CONTROL_CHARACTERS, '').slice(0, MAX_TEXT_LENGTH);
}

/** Keeps phone numbers printable: drops anything that is not a plausible digit/symbol sequence. */
export function sanitizePhone(phone?: string): string {
  if (!phone) return '';
  const trimmed = phone.trim();
  if (!/^[+\d\s().-]{5,30}$/.test(trimmed)) {
    return trimmed.slice(0, 30);
  }
  return trimmed;
}

/** Parses "16,5 км" / "16.5 km" / 16.5 into a bounded kilometre count. */
export function parseDistanceKm(distance?: string | number): number {
  if (typeof distance === 'number') {
    return Number.isFinite(distance) && distance >= 0 ? Math.min(distance, MAX_DISTANCE_KM) : 0;
  }
  if (!distance) return 0;

  const match = String(distance).replace(',', '.').trim().match(/(\d+(\.\d+)?)/);
  if (!match) return 0;

  const parsed = Number.parseFloat(match[1]);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(parsed, MAX_DISTANCE_KM);
}

/**
 * Date used to place a group on the timeline: explicit start date → creation date → latest
 * participant update → now.
 */
export function getGroupDateMs(group: Group, now: number = Date.now()): number {
  if (group.startDate) {
    const parsed = new Date(group.startDate).getTime();
    if (Number.isFinite(parsed)) return parsed;
  }
  if (group.createdAt && Number.isFinite(group.createdAt) && group.createdAt > 0) {
    return group.createdAt;
  }
  if (group.hikers?.length) {
    const timestamps = group.hikers
      .map((hiker) => hiker.lastUpdateTimestamp || 0)
      .filter((timestamp) => Number.isFinite(timestamp) && timestamp > 0);
    if (timestamps.length > 0) return Math.max(...timestamps);
  }
  return now;
}

/** Stable colour per difficulty, used by both the chart and the legend. */
export const DIFFICULTY_COLORS: Record<RouteDifficulty, string> = {
  Легко: '#10b981',
  Средне: '#f59e0b',
  Сложно: '#f97316',
  'Очень сложно': '#ef4444',
};

/** Groups filtered by free-text query and difficulty, keeping the report ordering. */
export function filterGroups(
  groups: readonly Group[],
  options: { query?: string; difficulty?: string } = {}
): Group[] {
  const query = options.query?.trim().toLowerCase() ?? '';
  const difficulty = options.difficulty ?? 'ALL';

  return groups.filter((group) => {
    if (difficulty !== 'ALL' && group.difficulty !== difficulty) return false;
    if (!query) return true;

    const haystack = [group.name, group.location, group.leaderName]
      .filter((value): value is string => typeof value === 'string')
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });
}
