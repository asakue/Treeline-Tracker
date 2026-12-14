import { describe, it, expect } from 'vitest';
import {
  DIFFICULTY_COLORS,
  filterGroups,
  getGroupDateMs,
  parseDistanceKm,
  sanitizePhone,
  sanitizeText,
} from '../lib/report-metrics';
import type { Group } from '@/core/domain/types';

function group(overrides: Partial<Group> = {}): Group {
  return {
    id: 'g1',
    name: 'Горный дозор',
    location: 'Приэльбрусье',
    distance: '16,5 км',
    difficulty: 'Сложно',
    hikers: [],
    ...overrides,
  };
}

describe('sanitizeText', () => {
  it('trims, strips control characters and falls back for empty input', () => {
    expect(sanitizeText('  Иван \u0007Петров ')).toBe('Иван Петров');
    expect(sanitizeText('')).toBe('—');
    expect(sanitizeText(undefined)).toBe('—');
    expect(sanitizeText(null, 'нет')).toBe('нет');
    expect(sanitizeText(42)).toBe('42');
    expect(sanitizeText('x'.repeat(400)).length).toBe(250);
  });
});

describe('sanitizePhone', () => {
  it('keeps valid numbers and truncates suspicious ones', () => {
    expect(sanitizePhone('+7 (900) 000-00-01')).toBe('+7 (900) 000-00-01');
    expect(sanitizePhone('')).toBe('');
    expect(sanitizePhone(undefined)).toBe('');
    expect(sanitizePhone('<script>alert(1)</script>')).toBe('<script>alert(1)</script>'.slice(0, 30));
  });
});

describe('parseDistanceKm', () => {
  it('parses Russian and latin formats', () => {
    expect(parseDistanceKm('16,5 км')).toBe(16.5);
    expect(parseDistanceKm('16.5 km')).toBe(16.5);
    expect(parseDistanceKm('8 км')).toBe(8);
    expect(parseDistanceKm(12.25)).toBe(12.25);
  });

  it('never returns a negative, NaN or absurd value', () => {
    expect(parseDistanceKm('-5 км')).toBe(5); // sign is dropped, magnitude matters for totals
    expect(parseDistanceKm('abc')).toBe(0);
    expect(parseDistanceKm('')).toBe(0);
    expect(parseDistanceKm(undefined)).toBe(0);
    expect(parseDistanceKm(Number.NaN)).toBe(0);
    expect(parseDistanceKm('99999 км')).toBe(9999);
  });
});

describe('getGroupDateMs', () => {
  const now = 1_700_000_000_000;

  it('prefers the start date, then creation date, then participant updates', () => {
    expect(getGroupDateMs(group({ startDate: '2026-01-15' }), now)).toBe(
      new Date('2026-01-15').getTime()
    );
    expect(getGroupDateMs(group({ createdAt: 1_600_000_000_000 }), now)).toBe(1_600_000_000_000);
    expect(
      getGroupDateMs(
        group({
          hikers: [
            { id: 'h1', lastUpdateTimestamp: 1_650_000_000_000 },
            { id: 'h2', lastUpdateTimestamp: 1_660_000_000_000 },
          ],
        } as Partial<Group>),
        now
      )
    ).toBe(1_660_000_000_000);
  });

  it('falls back to now for an empty group and heals invalid dates', () => {
    expect(getGroupDateMs(group(), now)).toBe(now);
    expect(getGroupDateMs(group({ startDate: 'not-a-date' }), now)).toBe(now);
    expect(getGroupDateMs(group({ createdAt: Number.NaN }), now)).toBe(now);
  });
});

describe('filterGroups', () => {
  const groups = [
    group({ id: 'g1', name: 'Горный дозор', difficulty: 'Сложно', location: 'Приэльбрусье' }),
    group({ id: 'g2', name: 'Лёгкая прогулка', difficulty: 'Легко', location: 'Кавказ' }),
  ];

  it('filters by difficulty and free text across name, location and leader', () => {
    expect(filterGroups(groups, { difficulty: 'Легко' }).map((g) => g.id)).toEqual(['g2']);
    expect(filterGroups(groups, { query: 'приэльбрусье' }).map((g) => g.id)).toEqual(['g1']);
    expect(filterGroups(groups, { query: '  ДОЗОР ' }).map((g) => g.id)).toEqual(['g1']);
    expect(
      filterGroups([group({ leaderName: 'Алексей Смирнов' })], { query: 'смирнов' }).length
    ).toBe(1);
  });

  it('returns everything when no filter is applied', () => {
    expect(filterGroups(groups)).toHaveLength(2);
    expect(filterGroups(groups, { difficulty: 'ALL', query: '   ' })).toHaveLength(2);
  });
});

describe('DIFFICULTY_COLORS', () => {
  it('covers every difficulty with a stable colour', () => {
    expect(Object.keys(DIFFICULTY_COLORS)).toEqual(['Легко', 'Средне', 'Сложно', 'Очень сложно']);
    for (const colour of Object.values(DIFFICULTY_COLORS)) {
      expect(colour).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});
