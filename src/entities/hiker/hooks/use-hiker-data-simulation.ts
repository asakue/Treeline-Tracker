'use client';

import { useEffect, useState } from 'react';
import type { Hiker } from '@/entities/hiker';
import { demoMode } from '@/core/demo/demo-mode';
import { advanceSyntheticHikers, createSyntheticHikers } from '@/core/demo/synthetic-hikers';

/** How often the demo participants move. Nothing runs while demo mode is off. */
export const DEMO_TICK_MS = 5000;

/**
 * Returns the synthetic participants of the current **demo mode**.
 *
 * Contract:
 * - demo mode off (default) → always an empty array, no timers, no state churn;
 * - demo mode on → a stable set of participants tagged `source: 'simulated'`.
 *
 * The hook is the only place that runs the simulation loop, so live telemetry can never be
 * mutated by a background effect.
 */
export const useHikerDataSimulation = (): Hiker[] => {
  const [enabled, setEnabled] = useState<boolean>(() => demoMode.isEnabled());
  const [hikers, setHikers] = useState<Hiker[]>([]);

  useEffect(() => demoMode.subscribe(setEnabled), []);

  useEffect(() => {
    if (!enabled) {
      setHikers([]);
      return;
    }

    setHikers(createSyntheticHikers());
    const interval = setInterval(() => {
      setHikers((previous) => advanceSyntheticHikers(previous));
    }, DEMO_TICK_MS);

    return () => clearInterval(interval);
  }, [enabled]);

  return hikers;
};
