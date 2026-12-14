import { describe, it, expect } from 'vitest';
import {
  NO_POSITION_LABEL,
  describePosition,
  isValidLatitude,
  isValidLongitude,
  toPosition,
  withNormalizedPosition,
} from '../member-position';
import { GroupSchema } from '../schemas';

const ELBRUS = { latitude: 43.355, longitude: 42.4392 };

describe('toPosition', () => {
  it('prefers the numeric fields', () => {
    expect(toPosition({ ...ELBRUS, lastLocation: { latitude: 1, longitude: 2 } })).toEqual(ELBRUS);
  });

  it('falls back to the latest telemetry point', () => {
    expect(
      toPosition({ lastLocation: { latitude: 43.2, longitude: 42.1 }, coords: '43.9° с.ш.' })
    ).toEqual({ latitude: 43.2, longitude: 42.1 });
  });

  it('parses a legacy label only as a last resort', () => {
    expect(toPosition({ coords: '43.3550° с.ш., 42.4392° в.д.' })).toEqual(ELBRUS);
    expect(toPosition({ coords: '33.4489° ю.ш., 70.6693° з.д.' })).toEqual({
      latitude: -33.4489,
      longitude: -70.6693,
    });
  });

  it('returns null instead of guessing', () => {
    expect(toPosition(undefined)).toBeNull();
    expect(toPosition({})).toBeNull();
    expect(toPosition({ coords: 'Ожидание геоданных' })).toBeNull();
    expect(toPosition({ coords: '43.3550° с.ш.' })).toBeNull();
    expect(toPosition({ latitude: 43.3 })).toBeNull();
    expect(toPosition({ latitude: 91, longitude: 42 })).toBeNull();
    expect(toPosition({ latitude: 43, longitude: 181 })).toBeNull();
    expect(toPosition({ latitude: Number.NaN, longitude: 42 })).toBeNull();
  });
});

describe('describePosition', () => {
  it('derives the label from the numeric position', () => {
    expect(describePosition(ELBRUS)).toBe('43.3550° с.ш., 42.4392° в.д.');
  });

  it('keeps a meaningful non-coordinate label and otherwise reports hidden coordinates', () => {
    expect(describePosition({ coords: 'Ожидание геоданных' })).toBe('Ожидание геоданных');
    expect(describePosition({})).toBe(NO_POSITION_LABEL);
    expect(describePosition(null)).toBe(NO_POSITION_LABEL);
  });
});

describe('coordinate guards', () => {
  it('accepts only finite values inside the geographic range', () => {
    expect(isValidLatitude(0)).toBe(true);
    expect(isValidLatitude(-90)).toBe(true);
    expect(isValidLatitude(90.0001)).toBe(false);
    expect(isValidLatitude(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidLatitude('43')).toBe(false);
    expect(isValidLongitude(180)).toBe(true);
    expect(isValidLongitude(-180.5)).toBe(false);
  });
});

describe('withNormalizedPosition', () => {
  it('migrates a legacy label to numeric coordinates and canonicalises the label', () => {
    const migrated = withNormalizedPosition({
      id: 'm1',
      coords: '43.3550° с.ш., 42.43920° в.д.',
    });

    expect(migrated.latitude).toBe(ELBRUS.latitude);
    expect(migrated.longitude).toBe(ELBRUS.longitude);
    expect(migrated.coords).toBe('43.3550° с.ш., 42.4392° в.д.');
  });

  it('re-derives a stale label from the numbers', () => {
    const normalized = withNormalizedPosition({ ...ELBRUS, coords: '99° с.ш., 99° в.д.' });
    expect(normalized.coords).toBe('43.3550° с.ш., 42.4392° в.д.');
  });

  it('leaves a record without a usable position untouched', () => {
    const member = { coords: 'Ожидание геоданных' };
    expect(withNormalizedPosition(member)).toEqual(member);
  });
});

describe('MemberSchema migration', () => {
  const legacyMember = {
    id: 'm1',
    name: 'Иван Петров',
    avatar: '',
    status: 'На тропе',
    battery: 80,
    // Only the display label — exactly what pre-0.6.5 records look like.
    coords: '43.3550° с.ш., 42.4392° в.д.',
    lastUpdate: 'только что',
    lastUpdateTimestamp: 1_700_000_000_000,
  };

  it('upgrades stored label-only members to numeric coordinates', () => {
    const parsed = GroupSchema.parse({
      id: 'g1',
      name: 'Группа',
      location: 'Приэльбрусье',
      distance: '5 км',
      difficulty: 'Средне',
      hikers: [legacyMember],
    });

    expect(parsed.hikers[0].latitude).toBe(ELBRUS.latitude);
    expect(parsed.hikers[0].longitude).toBe(ELBRUS.longitude);
    expect(parsed.hikers[0].coords).toBe('43.3550° с.ш., 42.4392° в.д.');
  });

  it('keeps a member without a GPS fix valid', () => {
    const parsed = GroupSchema.parse({
      id: 'g1',
      name: 'Группа',
      location: 'Приэльбрусье',
      distance: '5 км',
      difficulty: 'Средне',
      hikers: [{ ...legacyMember, coords: 'Ожидание геоданных' }],
    });

    expect(parsed.hikers[0].latitude).toBeUndefined();
    expect(parsed.hikers[0].coords).toBe('Ожидание геоданных');
    expect(toPosition(parsed.hikers[0])).toBeNull();
  });
});
