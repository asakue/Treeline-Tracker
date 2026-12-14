'use client';

/**
 * View/action guard for the interface.
 *
 * `RoleGate` hides or replaces content the current role cannot use, and explains *why* instead of
 * silently rendering nothing. It is a UX guard only — the server independently rejects any request
 * the role is not allowed to make.
 */

import React, { useSyncExternalStore, type ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { Rbac } from '@/core/security/rbac-service';
import { ROLE_PERMISSIONS, explainDenial, type Permission } from '@/core/security/permissions';
import type { UserRole } from '@/core/domain/types';

/** Bound subscription: `Rbac.subscribe` needs its instance context. */
const subscribeToSession = (listener: () => void) => Rbac.subscribe(listener);

/**
 * Sessions are returned as fresh objects, so the external store must snapshot primitives —
 * otherwise React sees a new snapshot on every render and loops forever.
 */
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

export interface AccessDeniedProps {
  title?: string;
  reason: string;
  /** Compact variant for inline blocks. */
  compact?: boolean;
  action?: ReactNode;
}

export function AccessDenied({
  title = 'Недоступно для вашей роли',
  reason,
  compact,
  action,
}: AccessDeniedProps) {
  const role = useSessionRole();

  return (
    <div
      className={
        compact
          ? 'rounded-md border border-border/60 bg-muted/30 p-3 flex items-start gap-2'
          : 'rounded-lg border border-border/70 bg-card p-5 flex flex-col items-center text-center gap-2'
      }
      data-testid="access-denied"
      role="status"
    >
      <div className="flex items-center gap-1.5 text-amber-500">
        <Lock className="size-4 shrink-0" />
        <span className="text-xs font-semibold">{title}</span>
      </div>
      <p className="text-[11px] text-muted-foreground leading-relaxed max-w-md">{reason}</p>
      <p className="text-[10px] font-mono text-muted-foreground/80">
        текущая роль: {ROLE_PERMISSIONS[role].label}
      </p>
      {action}
    </div>
  );
}

export interface RoleGateProps {
  permission?: Permission;
  /** Roles allowed to see the children; checked in addition to `permission` when both are given. */
  roles?: readonly UserRole[];
  children: ReactNode;
  /** Rendered instead of the children when access is denied. */
  fallback?: ReactNode;
  compact?: boolean;
}

export function RoleGate({ permission, roles, children, fallback, compact }: RoleGateProps) {
  const role = useSessionRole();
  const isMfaVerified = useSessionMfa();

  const roleAllowed = !roles || roles.includes(role);
  const permissionAllowed = !permission || Rbac.hasPermission(permission);

  if (roleAllowed && permissionAllowed) {
    return <>{children}</>;
  }

  if (fallback) return <>{fallback}</>;

  return (
    <AccessDenied
      compact={compact}
      reason={
        permission
          ? explainDenial(role, permission, { isMfaVerified })
          : `Роль «${ROLE_PERMISSIONS[role].label}» не имеет доступа к этому разделу.`
      }
    />
  );
}
