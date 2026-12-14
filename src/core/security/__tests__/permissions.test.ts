import { describe, it, expect } from 'vitest';
import {
  MFA_GATED_PERMISSIONS,
  PERMISSION_LABELS,
  ROLE_ORDER,
  ROLE_PERMISSIONS,
  can,
  describePermissions,
  explainDenial,
  rolesWith,
  type Permission,
} from '../permissions';

const ALL: Permission[] = Object.keys(PERMISSION_LABELS) as Permission[];

describe('Role capability matrix', () => {
  it('covers every role and every capability', () => {
    expect(ROLE_ORDER).toEqual(['hiker', 'guide', 'rescuer', 'admin']);
    for (const role of ROLE_ORDER) {
      const capability = ROLE_PERMISSIONS[role];
      expect(capability.label.length).toBeGreaterThan(0);
      expect(capability.description.length).toBeGreaterThan(0);
      expect(Object.keys(capability.permissions).sort()).toEqual([...ALL].sort());
    }
  });

  it('never narrows an admin and never widens a hiker', () => {
    for (const permission of ALL) {
      expect(can('admin', permission, { isMfaVerified: true })).toBe(true);
    }
    expect(can('hiker', 'canCreateGroup')).toBe(false);
    expect(can('hiker', 'canViewAllTelemetries')).toBe(false);
    expect(can('hiker', 'canAccessSARAI')).toBe(false);
    expect(can('hiker', 'canTriggerSOS')).toBe(true);
  });

  it('describes the difference between guide and rescuer', () => {
    // Guide runs expeditions, rescuer handles incidents.
    expect(can('guide', 'canCreateGroup')).toBe(true);
    expect(can('guide', 'canAccessSARAI')).toBe(false);
    expect(can('rescuer', 'canCreateGroup')).toBe(false);
    expect(can('rescuer', 'canAccessSARAI', { isMfaVerified: true })).toBe(true);
    expect(can('rescuer', 'canAcknowledgeEmergency')).toBe(true);
  });

  it('keeps personal-data capabilities behind MFA', () => {
    const rescuerGated = MFA_GATED_PERMISSIONS.filter(
      (permission) => ROLE_PERMISSIONS.rescuer.permissions[permission]
    );
    expect(rescuerGated.length).toBeGreaterThan(0);

    for (const permission of rescuerGated) {
      // Role grants it, but a rescuer without the second factor does not get it.
      expect(can('rescuer', permission)).toBe(false);
      expect(can('rescuer', permission, { isMfaVerified: true })).toBe(true);
    }

    // Roles that do not require MFA are unaffected by its absence.
    expect(can('guide', 'canViewAuditLog')).toBe(true);
    // Admin holds every capability, but only after confirming the second factor.
    for (const permission of MFA_GATED_PERMISSIONS) {
      expect(can('admin', permission)).toBe(false);
      expect(can('admin', permission, { isMfaVerified: true })).toBe(true);
    }
  });

  it('explains denials in user-facing terms', () => {
    expect(explainDenial('hiker', 'canAccessSARAI')).toMatch(/не имеет этого права/i);
    expect(explainDenial('rescuer', 'canAccessSARAI')).toMatch(/MFA/);
    // Once the capability is available the explanation falls back to the generic wording.
    expect(explainDenial('admin', 'canAccessSARAI', { isMfaVerified: true })).toMatch(/не имеет этого права/i);
  });

  it('lists the roles that hold a capability', () => {
    expect(rolesWith('canCreateGroup')).toEqual(['guide', 'admin']);
    expect(rolesWith('canAccessSARAI')).toEqual(['rescuer', 'admin']);
    expect(rolesWith('canTriggerSOS')).toEqual(['hiker', 'guide', 'rescuer', 'admin']);
  });

  it('produces a display list that matches the matrix', () => {
    const panel = describePermissions('rescuer', { isMfaVerified: false });
    expect(panel).toHaveLength(ALL.length);
    expect(panel.every((entry) => entry.label.length > 0)).toBe(true);

    const granted = panel.filter((entry) => entry.granted).map((entry) => entry.key);
    expect(granted).toContain('canAcknowledgeEmergency');
    expect(granted).not.toContain('canAccessSARAI');

    // Locked entries are exactly the MFA-gated ones the role would otherwise hold.
    const locked = panel.filter((entry) => entry.lockedByMfa).map((entry) => entry.key);
    const expectedLocked = MFA_GATED_PERMISSIONS.filter(
      (permission) => ROLE_PERMISSIONS.rescuer.permissions[permission]
    );
    expect(locked.sort()).toEqual([...expectedLocked].sort());

    const verified = describePermissions('rescuer', { isMfaVerified: true });
    expect(verified.filter((entry) => entry.lockedByMfa)).toHaveLength(0);
    expect(verified.find((entry) => entry.key === 'canAccessSARAI')?.granted).toBe(true);
  });
});
