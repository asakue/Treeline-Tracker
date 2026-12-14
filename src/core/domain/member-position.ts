/**
 * @fileoverview Numeric position model for members.
 *
 * Coordinates must never be treated as text: a display label such as
 * `"43.3550° с.ш., 42.4392° в.д."` is a *rendering* of a numeric position, not its storage form.
 * Parsing that label back (with a regex) loses precision, breaks on any format change and made
 * geofences, map markers and analytics fragile.
 *
 * This module is the single place that decides where a member actually is:
 *   1. `latitude` / `longitude` — the source of truth;
 *   2. `lastLocation` — the latest telemetry point, when the flat fields are absent;
 *   3. legacy `coords` string — parsed **once** during migration and then cached in the record.
 *
 * Views therefore call `toPosition()` / `describePosition()` and never touch strings themselves.
 */

import { formatCoordinates, parseCoordinates } from './geo';
import type { Member } from './types';

/** Minimal shape needed to locate a member; matches `Member` and older stored records. */
export interface PositionLike {
  latitude?: number;
  longitude?: number;
  coords?: string;
  lastLocation?: { latitude?: number; longitude?: number } | null;
}

export interface Position {
  latitude: number;
  longitude: number;
}

/** Label used when a member has no usable GPS fix. */
export const NO_POSITION_LABEL = 'Координаты скрыты';

export function isValidLatitude(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= -90 && value <= 90;
}

export function isValidLongitude(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= -180 && value <= 180;
}

/**
 * Resolves the numeric position of a member, or `null` when it is unknown.
 * Never throws: bad data degrades to "no position" instead of breaking a render.
 */
export function toPosition(record: PositionLike | null | undefined): Position | null {
  if (!record) return null;

  if (isValidLatitude(record.latitude) && isValidLongitude(record.longitude)) {
    return { latitude: record.latitude, longitude: record.longitude };
  }

  const last = record.lastLocation;
  if (last && isValidLatitude(last.latitude) && isValidLongitude(last.longitude)) {
    return { latitude: last.latitude, longitude: last.longitude };
  }

  if (record.coords) {
    const parsed = parseCoordinates(record.coords);
    if (parsed && isValidLatitude(parsed[0]) && isValidLongitude(parsed[1])) {
      return { latitude: parsed[0], longitude: parsed[1] };
    }
  }

  return null;
}

/** Human-readable coordinate label, derived from the numeric position. */
export function describePosition(record: PositionLike | null | undefined): string {
  const position = toPosition(record);
  if (position) return formatCoordinates(position.latitude, position.longitude);

  // Keep a meaningful non-coordinate label ("Ожидание геоданных") instead of a generic string.
  const label = record?.coords?.trim();
  return label && label.length > 0 ? label : NO_POSITION_LABEL;
}

/**
 * Fills the numeric fields from a legacy label (one-off migration) and re-derives the label from
 * the numbers, so stored records converge on one canonical representation.
 * Records without any usable position are returned untouched.
 */
export function withNormalizedPosition<T extends PositionLike>(record: T): T & Partial<Position> {
  const position = toPosition(record);
  if (!position) return record;

  return {
    ...record,
    latitude: position.latitude,
    longitude: position.longitude,
    coords: formatCoordinates(position.latitude, position.longitude),
  };
}

/** Normalizes every member of a list; used when loading and validating groups. */
export function withNormalizedPositions(members: readonly Member[]): Member[] {
  return members.map((member) => withNormalizedPosition(member) as Member);
}
