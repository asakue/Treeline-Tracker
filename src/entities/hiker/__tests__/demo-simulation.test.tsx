import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { demoMode } from '@/core/demo/demo-mode';
import { toPosition } from '@/core/domain/member-position';
import { formatCoordinates } from '@/core/domain/geo';
import { DEMO_TICK_MS, useHikerDataSimulation } from '../hooks/use-hiker-data-simulation';

describe('useHikerDataSimulation', () => {
  beforeEach(() => {
    demoMode.reset();
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns nothing and schedules no timer while demo mode is off', () => {
    const { result } = renderHook(() => useHikerDataSimulation());

    expect(result.current).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('produces clearly tagged synthetic participants when demo mode is enabled', () => {
    const { result } = renderHook(() => useHikerDataSimulation());

    act(() => {
      demoMode.setEnabled(true);
    });

    expect(result.current.length).toBeGreaterThan(0);
    expect(result.current.every((hiker) => hiker.source === 'simulated')).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('advances coordinates and battery over time', () => {
    const { result } = renderHook(() => useHikerDataSimulation());

    act(() => {
      demoMode.setEnabled(true);
    });

    const initialPosition = toPosition(result.current[0]);
    const initialBattery = result.current[0].battery;
    expect(initialPosition).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(DEMO_TICK_MS);
    });

    const nextPosition = toPosition(result.current[0]);
    expect(result.current[0].lastUpdateTimestamp).toBeGreaterThan(0);
    expect(result.current[0].battery).toBeLessThan(initialBattery);
    expect(result.current[0].lastLocation?.source).toBe('simulated');
    expect(nextPosition).not.toBeNull();
    // The numeric position moved and the label follows it (never the other way round).
    expect(nextPosition).not.toEqual(initialPosition);
    expect(result.current[0].coords).toBe(formatCoordinates(nextPosition!.latitude, nextPosition!.longitude, 6));
    expect(result.current[0].coords).not.toContain('NaN');
  });

  it('clears the data and stops the timer when demo mode is turned off again', () => {
    const { result } = renderHook(() => useHikerDataSimulation());

    act(() => {
      demoMode.setEnabled(true);
    });
    expect(result.current.length).toBeGreaterThan(0);

    act(() => {
      demoMode.setEnabled(false);
    });

    expect(result.current).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
