import { describe, it, expect, beforeEach, vi } from 'vitest';
import { demoMode, DEMO_MODE_STORAGE_KEY } from '../demo-mode';

describe('Demo mode controller', () => {
  beforeEach(() => {
    demoMode.reset();
    localStorage.clear();
  });

  it('is disabled by default — live data only', () => {
    expect(demoMode.isEnabled()).toBe(false);
  });

  it('persists the operator choice and notifies subscribers', () => {
    vi.useFakeTimers();
    const seen: boolean[] = [];
    const unsubscribe = demoMode.subscribe((enabled) => seen.push(enabled));

    demoMode.setEnabled(true);
    expect(demoMode.isEnabled()).toBe(true);
    expect(localStorage.getItem(DEMO_MODE_STORAGE_KEY)).toBe('1');

    demoMode.toggle();
    expect(demoMode.isEnabled()).toBe(false);
    expect(localStorage.getItem(DEMO_MODE_STORAGE_KEY)).toBe('0');

    expect(seen).toEqual([true, false]);

    unsubscribe();
    demoMode.setEnabled(true);
    expect(seen).toEqual([true, false]);

    vi.useRealTimers();
  });

  it('ignores repeated identical updates', () => {
    let notifications = 0;
    demoMode.subscribe(() => {
      notifications += 1;
    });

    demoMode.setEnabled(false);
    expect(notifications).toBe(0);

    demoMode.setEnabled(true);
    demoMode.setEnabled(true);
    expect(notifications).toBe(1);
  });

  it('treats any stored value other than "1" as disabled', () => {
    localStorage.setItem(DEMO_MODE_STORAGE_KEY, 'yes');
    demoMode.reset();

    // The controller reads storage on construction; `reset` must not resurrect it.
    expect(demoMode.isEnabled()).toBe(false);
  });
});
