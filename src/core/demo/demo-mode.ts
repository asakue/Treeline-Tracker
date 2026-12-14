/**
 * @fileoverview Demo Mode Controller
 *
 * Synthetic participants used to look like live telemetry: an always-on simulation merged
 * fake coordinates and a draining battery into the same structures the map renders. For a
 * search-and-rescue tool that is a safety hazard, so demonstration data is now an explicit,
 * opt-in mode:
 *
 * - off by default and persisted per browser;
 * - every synthetic record is tagged `source: 'simulated'`;
 * - the UI shows a permanent banner while the mode is active;
 * - the server rejects simulated records, so demo data can never be stored as real.
 */

import { AuditLogger } from '@/core/transport/audit-logger';

export const DEMO_MODE_STORAGE_KEY = 'treeline_demo_mode';

type DemoModeListener = (enabled: boolean) => void;

class DemoModeService {
  private enabled = false;
  private listeners = new Set<DemoModeListener>();

  constructor() {
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      try {
        this.enabled = window.localStorage.getItem(DEMO_MODE_STORAGE_KEY) === '1';
      } catch {
        // storage unavailable (private mode): stay disabled
      }
    }
  }

  /** Stable reference for `useSyncExternalStore`. */
  public readonly isEnabled = (): boolean => this.enabled;

  /** Stable reference for `useSyncExternalStore`. */
  public readonly subscribe = (listener: DemoModeListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public setEnabled(value: boolean): void {
    const next = Boolean(value);
    if (next === this.enabled) return;

    this.enabled = next;
    if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
      try {
        window.localStorage.setItem(DEMO_MODE_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore quota / privacy-mode failures
      }
    }

    AuditLogger.log(
      'DEMO',
      next
        ? '[ДЕМО-РЕЖИМ] Включены синтетические участники: данные помечены как simulated и не сохраняются на сервере'
        : '[ДЕМО-РЕЖИМ] Синтетические данные отключены, отображается только реальная телеметрия'
    );

    for (const listener of this.listeners) listener(next);
  }

  public toggle(): void {
    this.setEnabled(!this.enabled);
  }

  /** Test helper: returns the controller to a clean, disabled state. */
  public reset(): void {
    this.enabled = false;
    this.listeners.clear();
  }
}

export const demoMode = new DemoModeService();
