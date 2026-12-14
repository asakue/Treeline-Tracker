import { describe, it, expect, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { demoMode } from '@/core/demo/demo-mode';
import { DemoModeBanner } from '../ui/demo-mode-banner';
import { DemoModeToggle } from '../ui/demo-mode-toggle';

describe('Demo mode UI', () => {
  beforeEach(() => {
    demoMode.reset();
    localStorage.clear();
  });

  it('shows no banner while demo mode is off', () => {
    render(<DemoModeBanner />);
    expect(screen.queryByTestId('demo-mode-banner')).toBeNull();
  });

  it('shows a persistent warning and can be switched off from the banner', () => {
    render(<DemoModeBanner />);

    act(() => {
      demoMode.setEnabled(true);
    });

    const banner = screen.getByTestId('demo-mode-banner');
    expect(banner).toBeDefined();
    expect(banner.textContent).toMatch(/ДЕМО-РЕЖИМ/);
    expect(banner.textContent).toMatch(/синтетические/i);
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.getAttribute('aria-live')).toBe('polite');

    fireEvent.click(screen.getByRole('button', { name: /Выключить/i }));

    expect(demoMode.isEnabled()).toBe(false);
    expect(screen.queryByTestId('demo-mode-banner')).toBeNull();
  });

  it('exposes the state and toggling through the status-bar button', () => {
    render(<DemoModeToggle />);

    const button = screen.getByRole('button', { name: /Демо-режим/i });
    expect(button.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(button);
    expect(demoMode.isEnabled()).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(button);
    expect(demoMode.isEnabled()).toBe(false);
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });
});
