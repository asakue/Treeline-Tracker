import { describe, it, expect } from 'vitest';
import {
  BATTERY_DRAIN_PER_STEP,
  MAX_STEP_DEGREES,
  SYNTHETIC_SEEDS,
  advanceSyntheticHikers,
  createSyntheticGroup,
  createSyntheticHikers,
  formatTimeAgo,
  DEMO_COORDINATE_PRECISION,
} from '../synthetic-hikers';
import { formatCoordinates } from '@/core/domain/geo';
import { toPosition } from '@/core/domain/member-position';

function seededRandom(values: number[]): () => number {
  let index = 0;
  return () => values[index++ % values.length];
}

describe('Synthetic demo participants', () => {
  it('always tags its records as simulated', () => {
    const hikers = createSyntheticHikers(1_700_000_000_000);

    expect(hikers).toHaveLength(SYNTHETIC_SEEDS.length);
    for (const hiker of hikers) {
      expect(hiker.source).toBe('simulated');
      expect(hiker.lastLocation?.source).toBe('simulated');
      expect(hiker.name).toMatch(/демо/);
      expect(hiker.id.startsWith('sim-')).toBe(true);
    }
  });

  it('keeps numeric coordinates as the source of truth', () => {
    const [first] = createSyntheticHikers(1_700_000_000_000);

    expect(first.latitude).toBeTypeOf('number');
    expect(first.longitude).toBeTypeOf('number');
    expect(first.lastLocation?.latitude).toBe(first.latitude);
    expect(first.lastLocation?.longitude).toBe(first.longitude);
    // The label is derived from the numbers, not stored as the source of truth.
    expect(first.coords).toBe(
      formatCoordinates(first.latitude!, first.longitude!, DEMO_COORDINATE_PRECISION)
    );
    expect(first.coords).not.toContain('NaN');
  });

  it('moves participants by a bounded random step and drains the battery with a floor', () => {
    const [hiker] = createSyntheticHikers(1_000);
    const before = hiker.lastLocation!;

    const [moved] = advanceSyntheticHikers([hiker], {
      now: 2_000,
      random: seededRandom([1, 1]),
      batteryDrain: 3,
    });

    const after = moved.lastLocation!;
    expect(Math.abs(after.latitude - before.latitude)).toBeLessThanOrEqual(MAX_STEP_DEGREES / 2 + 1e-9);
    expect(Math.abs(after.longitude - before.longitude)).toBeLessThanOrEqual(MAX_STEP_DEGREES / 2 + 1e-9);
    // The flat numeric fields track the telemetry point exactly.
    expect(moved.latitude).toBe(after.latitude);
    expect(moved.longitude).toBe(after.longitude);
    expect(moved.battery).toBe(Number((hiker.battery - 3).toFixed(2)));
    expect(after.timestamp).toBe(2_000);

    // Battery never goes below zero, no matter how long the demo runs.
    const exhausted = advanceSyntheticHikers([{ ...hiker, battery: 0.01 }], { batteryDrain: 50 });
    expect(exhausted[0].battery).toBe(0);
  });

  it('defaults the drain rate and never produces out-of-range coordinates', () => {
    const [hiker] = createSyntheticHikers(1_000);
    const [moved] = advanceSyntheticHikers([hiker], { random: seededRandom([0.999, 0.999]) });

    expect(moved.battery).toBeCloseTo(hiker.battery - BATTERY_DRAIN_PER_STEP, 5);
    expect(Math.abs(moved.lastLocation!.latitude)).toBeLessThanOrEqual(90);
    expect(Math.abs(moved.lastLocation!.longitude)).toBeLessThanOrEqual(180);
  });

  it('leaves a record without numeric coordinates untouched instead of re-parsing its label', () => {
    const [hiker] = createSyntheticHikers(1_000);
    const withoutLocation = { ...hiker, lastLocation: undefined };

    const [advanced] = advanceSyntheticHikers([withoutLocation], { now: 5_000 });

    expect(advanced.coords).toBe(hiker.coords);
    expect(toPosition(advanced)).toEqual({ latitude: hiker.latitude, longitude: hiker.longitude });
    expect(advanced.lastUpdateTimestamp).toBe(5_000);
    expect(advanced.battery).toBeLessThan(hiker.battery);
  });

  it('marks the demo group and its participants as simulated', () => {
    const hikers = createSyntheticHikers(1_700_000_000_000);
    const group = createSyntheticGroup(hikers, 1_700_000_000_000);

    expect(group.id).toBe('grp_demo');
    expect(group.source).toBe('simulated');
    expect(group.hikers).toHaveLength(hikers.length);
    expect(group.name).toMatch(/Демо-группа/);
    // The group never shares synthetic member objects (no accidental aliasing).
    expect(group.hikers).not.toBe(hikers);
  });
});

describe('Coordinate and time formatting', () => {
  it('formats both hemispheres correctly', () => {
    expect(formatCoordinates(43.3499, 42.4453, 6)).toBe('43.349900° с.ш., 42.445300° в.д.');
    expect(formatCoordinates(-33.4489, -70.6693, 6)).toBe('33.448900° ю.ш., 70.669300° з.д.');
  });

  it('formats relative timestamps, never negative', () => {
    expect(formatTimeAgo(1_000_000, 1_000_000)).toBe('только что');
    expect(formatTimeAgo(1_000_000, 1_030_000)).toBe('30 с назад');
    expect(formatTimeAgo(1_000_000, 1_000_000 + 5 * 60_000)).toBe('5 мин назад');
    expect(formatTimeAgo(1_000_000, 1_000_000 + 2 * 3_600_000)).toBe('2 ч назад');
    // A clock that went backwards must not produce a negative age.
    expect(formatTimeAgo(2_000_000, 1_000_000)).toBe('только что');
  });
});
