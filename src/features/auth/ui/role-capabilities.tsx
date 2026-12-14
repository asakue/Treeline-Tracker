'use client';

/**
 * Role capability panel: "what this role may do", plus a compact matrix of all roles.
 *
 * Shown in the profile (security card) and in «О системе», so a user can see exactly which
 * capabilities their role grants — and what the neighbouring roles grant — without guessing from
 * which buttons happen to be visible. The matrix comes from `core/security/permissions.ts`, so the
 * interface, the docs and the tests cannot drift apart.
 */

import React, { useMemo, useState, useSyncExternalStore } from 'react';
import { Badge } from '@/shared/ui/primitives/badge';
import { Check, Lock, Minus, ShieldAlert, ShieldCheck } from 'lucide-react';
import { cn } from '@/shared/lib/utils';
import { Rbac } from '@/core/security/rbac-service';
import {
  PERMISSION_LABELS,
  ROLE_ORDER,
  ROLE_PERMISSIONS,
  describePermissions,
  type Permission,
} from '@/core/security/permissions';
import type { UserRole } from '@/core/domain/types';
import { demoMode } from '@/core/demo/demo-mode';

const ALL_PERMISSIONS = Object.keys(PERMISSION_LABELS) as Permission[];

/** Bound subscription: `Rbac.subscribe` needs its instance context. */
const subscribeToSession = (listener: () => void) => Rbac.subscribe(listener);
const subscribeToDemo = (listener: () => void) => demoMode.subscribe(() => listener());

function useSessionRole(): UserRole {
  return useSyncExternalStore(
    subscribeToSession,
    () => Rbac.getSession().role,
    () => 'hiker' as UserRole
  );
}

function useSessionMfa(): boolean {
  return useSyncExternalStore(
    subscribeToSession,
    () => Rbac.getSession().isMfaVerified,
    () => false
  );
}

function useDemoEnabled(): boolean {
  return useSyncExternalStore(
    subscribeToDemo,
    () => demoMode.isEnabled(),
    () => false
  );
}

export interface RoleCapabilitiesPanelProps {
  /** Compact mode hides the per-capability descriptions (used in dialogs). */
  compact?: boolean;
  className?: string;
}

export function RoleCapabilitiesPanel({ compact = false, className }: RoleCapabilitiesPanelProps) {
  const role = useSessionRole();
  const isMfaVerified = useSessionMfa();
  const demoEnabled = useDemoEnabled();
  const [showMatrix, setShowMatrix] = useState(false);

  const capabilities = useMemo(
    () => describePermissions(role, { isMfaVerified }),
    [role, isMfaVerified]
  );

  const granted = capabilities.filter((entry) => entry.granted).length;
  const roleMeta = ROLE_PERMISSIONS[role];

  return (
    <div className={cn('space-y-3', className)} data-testid="role-capabilities">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="size-4 text-primary shrink-0" />
            <span className="text-xs font-semibold text-foreground truncate">{roleMeta.label}</span>
          </div>
          <p className="text-[11px] text-muted-foreground mt-0.5">{roleMeta.description}</p>
        </div>
        <Badge variant="outline" className="text-[10px] font-mono shrink-0">
          {granted}/{capabilities.length}
        </Badge>
      </div>

      {roleMeta.requiresMfa && (
        <div
          className={cn(
            'flex items-center gap-1.5 rounded border px-2 py-1.5 text-[11px]',
            isMfaVerified
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
          )}
        >
          <ShieldAlert className="size-3.5 shrink-0" />
          <span>
            {isMfaVerified
              ? 'Второй фактор подтверждён — полномочия роли активны'
              : 'Требуется MFA: доступ к персональным данным закрыт до подтверждения'}
          </span>
        </div>
      )}

      <ul className="space-y-1">
        {capabilities.map((entry) => (
          <li
            key={entry.key}
            className="flex items-start gap-2 rounded px-1.5 py-1 hover:bg-muted/40"
            data-permission={entry.key}
            data-granted={entry.granted}
          >
            <span className="mt-0.5 shrink-0" aria-hidden>
              {entry.granted ? (
                <Check className="size-3.5 text-emerald-500" />
              ) : entry.lockedByMfa ? (
                <Lock className="size-3.5 text-amber-500" />
              ) : (
                <Minus className="size-3.5 text-muted-foreground/50" />
              )}
            </span>
            <div className="min-w-0">
              <span
                className={cn(
                  'text-[11px] font-medium block',
                  entry.granted ? 'text-foreground' : 'text-muted-foreground'
                )}
              >
                {entry.label}
                {entry.lockedByMfa && !compact && (
                  <span className="ml-1 text-[10px] text-amber-500">(нужен MFA)</span>
                )}
              </span>
              {!compact && (
                <span className="text-[10px] text-muted-foreground block leading-tight">
                  {entry.description}
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>

      <button
        type="button"
        onClick={() => setShowMatrix((prev) => !prev)}
        className="w-full text-[11px] text-primary hover:underline text-left cursor-pointer"
        aria-expanded={showMatrix}
      >
        {showMatrix ? 'Скрыть матрицу ролей' : 'Показать матрицу ролей (все 4)'}
      </button>

      {showMatrix && (
        <div className="overflow-x-auto rounded border border-border/60" data-testid="role-matrix">
          <table className="w-full text-[10px] border-collapse">
            <thead>
              <tr className="bg-muted/50">
                <th className="text-left font-medium p-1.5 sticky left-0 bg-muted/50">Право</th>
                {ROLE_ORDER.map((entryRole) => (
                  <th
                    key={entryRole}
                    className={cn(
                      'p-1.5 font-medium whitespace-nowrap',
                      entryRole === role && 'text-primary'
                    )}
                  >
                    {ROLE_PERMISSIONS[entryRole].shortLabel}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ALL_PERMISSIONS.map((permission) => (
                <tr key={permission} className="border-t border-border/40">
                  <td className="p-1.5 text-left text-muted-foreground sticky left-0 bg-card">
                    {PERMISSION_LABELS[permission].label}
                  </td>
                  {ROLE_ORDER.map((entryRole) => (
                    <td key={`${permission}-${entryRole}`} className="p-1.5 text-center">
                      {ROLE_PERMISSIONS[entryRole].permissions[permission] ? (
                        <Check className="size-3 text-emerald-500 mx-auto" aria-label="есть" />
                      ) : (
                        <Minus className="size-3 text-muted-foreground/40 mx-auto" aria-label="нет" />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-[10px] text-muted-foreground leading-tight">
        Роль назначается сервером: смена выполняется администратором, интерфейс лишь скрывает
        недоступные действия. Демо-режим: {demoEnabled ? 'включён (данные синтетические)' : 'выключен'}.
      </p>
    </div>
  );
}
