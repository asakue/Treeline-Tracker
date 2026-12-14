'use client';

import React, { useSyncExternalStore } from 'react';
import { FlaskConical } from 'lucide-react';
import { demoMode } from '@/core/demo/demo-mode';
import { Button } from '@/shared/ui/primitives/button';
import { cn } from '@/shared/lib/utils';

/**
 * Status-bar toggle for demo mode. Off by default: live data only until an operator opts in.
 */
export function DemoModeToggle() {
  const enabled = useSyncExternalStore(demoMode.subscribe, demoMode.isEnabled, () => false);

  return (
    <Button
      variant={enabled ? 'secondary' : 'ghost'}
      size="icon"
      onClick={() => demoMode.toggle()}
      aria-pressed={enabled}
      className={cn('size-8 shrink-0', !enabled && 'text-muted-foreground hover:text-foreground')}
      title={
        enabled
          ? 'Демо-режим включён: синтетические участники. Нажмите, чтобы показать только реальные данные'
          : 'Включить демо-режим (синтетические участники, не сохраняются на сервере)'
      }
    >
      <FlaskConical className="size-4 shrink-0" aria-hidden="true" />
      <span className="sr-only">Демо-режим</span>
    </Button>
  );
}

export default DemoModeToggle;
