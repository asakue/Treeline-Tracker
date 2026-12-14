'use client';

import React, { useSyncExternalStore } from 'react';
import { FlaskConical, X } from 'lucide-react';
import { demoMode } from '@/core/demo/demo-mode';
import { Button } from '@/shared/ui/primitives/button';

/**
 * Permanent, non-dismissible-until-disabled banner shown while demo mode is active.
 *
 * Search-and-rescue operators must never mistake synthetic participants for real ones, so the
 * warning stays on screen for as long as the mode is on and is announced to screen readers.
 */
export function DemoModeBanner() {
  const enabled = useSyncExternalStore(demoMode.subscribe, demoMode.isEnabled, () => false);
  if (!enabled) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="demo-mode-banner"
      className="bg-primary/15 border-b border-primary/40 px-3 py-1.5 text-xs text-primary flex items-center justify-center gap-2 shrink-0"
    >
      <FlaskConical className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="font-medium truncate">
        ДЕМО-РЕЖИМ: участники и координаты синтетические, не реальная телеметрия. Данные не сохраняются на сервере.
      </span>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => demoMode.setEnabled(false)}
        className="h-6 px-1.5 text-[11px] gap-1 text-primary hover:bg-primary/15 shrink-0"
      >
        <X className="size-3" aria-hidden="true" />
        <span>Выключить</span>
      </Button>
    </div>
  );
}

export default DemoModeBanner;
