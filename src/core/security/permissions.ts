/**
 * @fileoverview Role capability matrix — the single source of truth for "who may do what".
 *
 * This module is shared by:
 * - the interface (which screens and buttons a role sees),
 * - the documentation (`docs/02-requirements/rbac-matrix.md`, `ADR-021`),
 * - tests, so a permission cannot drift between code and docs.
 *
 * IMPORTANT: nothing here is an authorization boundary. The server re-checks every mutation
 * against the signed session (`src/infrastructure/auth/request-authenticator.ts`). The matrix only
 * decides what the interface *offers*, so a user never sees an action that would be rejected.
 */

import type { UserRole } from '@/core/domain/types';

export const ROLE_ORDER: readonly UserRole[] = ['hiker', 'guide', 'rescuer', 'admin'];

/** Every capability the interface can gate on. */
export type Permission =
  | 'canCreateGroup'
  | 'canEditGroup'
  | 'canDrawRoute'
  | 'canTriggerSOS'
  | 'canViewAllTelemetries'
  | 'canAcknowledgeEmergency'
  | 'canAccessSARAI'
  | 'canAccessChaosSimulator'
  | 'canViewAuditLog'
  | 'canManageRoles';

export interface RoleCapability {
  label: string;
  shortLabel: string;
  description: string;
  /** Capability → granted for this role. */
  permissions: Record<Permission, boolean>;
  /** Roles with personal data access must confirm a second factor before privileged screens open. */
  requiresMfa: boolean;
}

/** Human-readable labels for the capability list, shared by the profile card and the docs. */
export const PERMISSION_LABELS: Record<Permission, { label: string; description: string }> = {
  canCreateGroup: {
    label: 'Создание групп',
    description: 'Формировать экспедицию и добавлять участников',
  },
  canEditGroup: {
    label: 'Редактирование групп',
    description: 'Менять состав, радиус геозоны и данные группы',
  },
  canDrawRoute: {
    label: 'Маршруты',
    description: 'Рисовать и редактировать маршруты, вести архив',
  },
  canTriggerSOS: {
    label: 'Сигнал SOS',
    description: 'Отправить экстренный сигнал с координатами',
  },
  canViewAllTelemetries: {
    label: 'Телеметрия всех групп',
    description: 'Видеть координаты и батареи любых экспедиций',
  },
  canAcknowledgeEmergency: {
    label: 'Приём SOS',
    description: 'Подтверждать тревогу и вести реакцию на инцидент',
  },
  canAccessSARAI: {
    label: 'Расчёт секторов поиска (SAR)',
    description: 'Строить поисковые полигоны для потерявшегося туриста',
  },
  canAccessChaosSimulator: {
    label: 'Симулятор сбоев',
    description: 'Проверять поведение системы при потере связи',
  },
  canViewAuditLog: {
    label: 'Журнал аудита',
    description: 'Читать поток событий безопасности и транспорта',
  },
  canManageRoles: {
    label: 'Управление ролями',
    description: 'Назначать роли и разбирать инциденты доступа',
  },
};

export const ROLE_PERMISSIONS: Record<UserRole, RoleCapability> = {
  hiker: {
    label: 'Турист (Hiker)',
    shortLabel: 'Турист',
    description: 'Участник похода: просмотр трека, отправка координат, SOS и чат',
    requiresMfa: false,
    permissions: {
      canCreateGroup: false,
      canEditGroup: false,
      canDrawRoute: false,
      canTriggerSOS: true,
      canViewAllTelemetries: false,
      canAcknowledgeEmergency: false,
      canAccessSARAI: false,
      canAccessChaosSimulator: false,
      canViewAuditLog: false,
      canManageRoles: false,
    },
  },
  guide: {
    label: 'Инструктор (Guide)',
    shortLabel: 'Инструктор',
    description: 'Руководитель группы: создание экспедиций, добавление участников, маршруты',
    requiresMfa: false,
    permissions: {
      canCreateGroup: true,
      canEditGroup: true,
      canDrawRoute: true,
      canTriggerSOS: true,
      canViewAllTelemetries: false,
      canAcknowledgeEmergency: true,
      canAccessSARAI: false,
      canAccessChaosSimulator: true,
      canViewAuditLog: true,
      canManageRoles: false,
    },
  },
  rescuer: {
    label: 'Спасатель (Rescuer)',
    shortLabel: 'Спасатель',
    description: 'Сотрудник ПСО / МЧС: приём SOS, расчёт секторов поиска, диспетчеризация',
    requiresMfa: true,
    permissions: {
      canCreateGroup: false,
      canEditGroup: false,
      canDrawRoute: true,
      canTriggerSOS: true,
      canViewAllTelemetries: true,
      canAcknowledgeEmergency: true,
      canAccessSARAI: true,
      canAccessChaosSimulator: true,
      canViewAuditLog: true,
      canManageRoles: false,
    },
  },
  admin: {
    label: 'Администратор (Admin)',
    shortLabel: 'Админ',
    description: 'Полный доступ: роли, аудит, симулятор сбоев, инфраструктура',
    requiresMfa: true,
    permissions: {
      canCreateGroup: true,
      canEditGroup: true,
      canDrawRoute: true,
      canTriggerSOS: true,
      canViewAllTelemetries: true,
      canAcknowledgeEmergency: true,
      canAccessSARAI: true,
      canAccessChaosSimulator: true,
      canViewAuditLog: true,
      canManageRoles: true,
    },
  },
};

/**
 * Capabilities that expose other people's personal data. When the role requires MFA and the
 * session has not confirmed the second factor, they stay closed.
 */
export const MFA_GATED_PERMISSIONS: readonly Permission[] = [
  'canViewAllTelemetries',
  'canAccessSARAI',
  'canViewAuditLog',
  'canManageRoles',
];

/** Resolves a capability for a role, taking the MFA state into account. */
export function can(
  role: UserRole,
  permission: Permission,
  options: { isMfaVerified?: boolean } = {}
): boolean {
  const capability = ROLE_PERMISSIONS[role];
  if (!capability) return false;
  if (!capability.permissions[permission]) return false;

  if (capability.requiresMfa && MFA_GATED_PERMISSIONS.includes(permission)) {
    return options.isMfaVerified === true;
  }
  return true;
}

export interface PermissionState {
  key: Permission;
  label: string;
  description: string;
  granted: boolean;
  /** Granted by the role but locked until MFA is confirmed. */
  lockedByMfa: boolean;
}

/** Full capability list for a session, in display order — used by the profile and about pages. */
export function describePermissions(
  role: UserRole,
  options: { isMfaVerified?: boolean } = {}
): PermissionState[] {
  const capability = ROLE_PERMISSIONS[role];
  return (Object.keys(PERMISSION_LABELS) as Permission[]).map((key) => {
    const roleGrants = capability?.permissions[key] ?? false;
    const granted = can(role, key, options);
    return {
      key,
      label: PERMISSION_LABELS[key].label,
      description: PERMISSION_LABELS[key].description,
      granted,
      lockedByMfa: roleGrants && !granted,
    };
  });
}

/** Reason a capability is unavailable, for the "access denied" panel. */
export function explainDenial(
  role: UserRole,
  permission: Permission,
  options: { isMfaVerified?: boolean } = {}
): string {
  const capability = ROLE_PERMISSIONS[role];
  if (!capability) return 'Роль не распознана — обратитесь к администратору.';
  if (capability.permissions[permission] && capability.requiresMfa && !options.isMfaVerified) {
    return `Роль «${capability.label}» имеет это право, но доступ к персональным данным требует подтверждения второго фактора (MFA).`;
  }
  return `Роль «${capability.label}» не имеет этого права. Нужна роль с расширенными полномочиями.`;
}

/** Roles that may see a view, for the navigation registry and the route guard. */
export function rolesWith(permission: Permission): UserRole[] {
  return ROLE_ORDER.filter((role) => ROLE_PERMISSIONS[role].permissions[permission]);
}
