import { describe, it, expect } from 'vitest';
import {
  DEMO_ID_PREFIX,
  createDemoDataset,
  createDemoGroups,
  createDemoRoutes,
  isDemoId,
} from '../demo-dataset';
import { toPosition } from '@/core/domain/member-position';

const NOW = 1_700_000_000_000;

describe('Demo dataset', () => {
  it('is deterministic for the same clock', () => {
    expect(createDemoDataset(NOW)).toEqual(createDemoDataset(NOW));
  });

  it('marks every group, member and telemetry point as simulated', () => {
    for (const group of createDemoGroups(NOW)) {
      expect(group.source).toBe('simulated');
      expect(isDemoId(group.id)).toBe(true);
      expect(group.hikers.length).toBeGreaterThan(0);
      for (const member of group.hikers) {
        expect(member.source).toBe('simulated');
        expect(member.lastLocation?.source).toBe('simulated');
        expect(member.name).toMatch(/демо/);
      }
    }
  });

  it('provides a dataset rich enough for the analytics report', () => {
    const { groups, routes } = createDemoDataset(NOW);

    expect(routes).toHaveLength(3);
    expect(groups).toHaveLength(3);
    const participants = groups.flatMap((group) => group.hikers);
    expect(participants).toHaveLength(12);
    expect(new Set(participants.map((p) => p.id)).size).toBe(12);
    // Groups reference demonstration routes that actually exist.
    for (const group of groups) {
      expect(routes.some((route) => route.id === group.routeId)).toBe(true);
    }
  });

  it('gives every participant real numeric coordinates and a derived label', () => {
    for (const group of createDemoGroups(NOW)) {
      for (const member of group.hikers) {
        const position = toPosition(member);
        expect(position).not.toBeNull();
        expect(Math.abs(position!.latitude)).toBeLessThanOrEqual(90);
        expect(Math.abs(position!.longitude)).toBeLessThanOrEqual(180);
        expect(member.coords).toContain('°');
      }
    }
  });

  it('uses obviously fake contact numbers', () => {
    for (const member of createDemoGroups(NOW).flatMap((group) => group.hikers)) {
      expect(member.phone).toMatch(/^\+7 \(900\) 000-00-\d{2}$/);
      expect(member.emergencyContact).toMatch(/Демо-контакт/);
    }
  });

  it('dates the demonstration activity so it lands inside report periods', () => {
    const { groups } = createDemoDataset(NOW);
    for (const group of groups) {
      expect(group.createdAt).toBeLessThan(NOW);
      expect(group.startDate).toBe(group.startDate?.slice(0, 10));
    }
    // Spread over the season: two recent expeditions and one older one.
    const ages = groups.map((group) => (NOW - (group.createdAt ?? NOW)) / (24 * 3600 * 1000));
    expect(ages).toEqual([14, 45, 100]);
  });

  it('builds routes with numeric paths and no archived flags', () => {
    for (const route of createDemoRoutes(NOW)) {
      expect(isDemoId(route.id)).toBe(true);
      expect(route.path.length).toBeGreaterThanOrEqual(2);
      expect(route.isArchived).toBe(false);
      expect(route.name).toMatch(/демо/);
    }
  });

  it('keeps the prefix helper honest', () => {
    expect(DEMO_ID_PREFIX).toBe('demo-');
    expect(isDemoId('grp_123')).toBe(false);
    expect(isDemoId('demo-grp-1')).toBe(true);
  });
});
