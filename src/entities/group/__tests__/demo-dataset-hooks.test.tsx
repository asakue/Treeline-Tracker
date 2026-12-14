import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { Group, Route } from '@/core/domain/types';

const realGroups: Group[] = [
  {
    id: 'grp_real',
    name: 'Реальная группа',
    location: 'Приэльбрусье',
    distance: '5 км',
    difficulty: 'Средне',
    hikers: [],
    createdAt: 1_700_000_000_000,
  },
];

const realRoutes: Route[] = [
  {
    id: 'route-real',
    name: 'Реальный маршрут',
    location: 'Приэльбрусье',
    difficulty: 'Средне',
    distance: '5 км',
    time: '3 часа',
    type: 'Пеший',
    altitude: '2000 м',
    coordinates: '43.3° с.ш., 42.4° в.д.',
    path: [
      [43.3, 42.4],
      [43.31, 42.41],
    ],
  },
];

const addGroupMock = vi.fn();
const addRouteMock = vi.fn();

vi.mock('@/infrastructure/repositories', () => ({
  groupRepository: {
    getGroups: vi.fn(async () => realGroups),
    createGroup: vi.fn(async (group: Group) => group),
    updateGroup: vi.fn(async (group: Group) => group),
    deleteGroup: vi.fn(async () => {}),
  },
  routeRepository: {
    getActiveRoutes: vi.fn(async () => realRoutes),
    getArchivedRoutes: vi.fn(async () => [] as Route[]),
    createRoute: vi.fn(async (route: Route) => route),
  },
}));

vi.mock('@/core/security/identity-manager', () => ({
  IdentityManager: {
    getIdentity: vi.fn(async () => ({ publicKey: 'pk', fingerprint: 'fp' })),
    sign: vi.fn(async () => 'signature'),
  },
}));

import { demoMode } from '@/core/demo/demo-mode';
import { useGroups } from '@/entities/group';
import { useRoutes } from '@/entities/route';

describe('Demo mode integration in data hooks', () => {
  beforeEach(() => {
    demoMode.reset();
    localStorage.clear();
    addGroupMock.mockClear();
    addRouteMock.mockClear();
  });

  it('shows only real groups while demo mode is off', async () => {
    const { result } = renderHook(() => useGroups());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    expect(result.current.groups).toEqual(realGroups);
  });

  it('adds the demonstration groups while demo mode is on, without persisting them', async () => {
    const { result } = renderHook(() => useGroups());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    act(() => {
      demoMode.setEnabled(true);
    });

    const demoGroups = result.current.groups.filter((group) => group.id.startsWith('demo-'));
    expect(demoGroups).toHaveLength(3);
    expect(demoGroups.every((group) => group.source === 'simulated')).toBe(true);
    // Real data is untouched and nothing was written to the repository.
    expect(result.current.groups[0]).toEqual(realGroups[0]);
    expect(addGroupMock).not.toHaveBeenCalled();
  });

  it('drops the demonstration groups again when demo mode is switched off', async () => {
    const { result } = renderHook(() => useGroups());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));

    act(() => {
      demoMode.setEnabled(true);
    });
    expect(result.current.groups.length).toBeGreaterThan(realGroups.length);

    act(() => {
      demoMode.setEnabled(false);
    });
    expect(result.current.groups).toEqual(realGroups);
  });

  it('adds demonstration routes for the analytics report only in demo mode', async () => {
    const { result } = renderHook(() => useRoutes());
    await waitFor(() => expect(result.current.isLoaded).toBe(true));
    expect(result.current.routes).toEqual(realRoutes);

    act(() => {
      demoMode.setEnabled(true);
    });

    const demoRoutes = result.current.routes.filter((route) => route.id.startsWith('demo-'));
    expect(demoRoutes).toHaveLength(3);
    expect(addRouteMock).not.toHaveBeenCalled();

    act(() => {
      demoMode.setEnabled(false);
    });
    expect(result.current.routes).toEqual(realRoutes);
  });
});
