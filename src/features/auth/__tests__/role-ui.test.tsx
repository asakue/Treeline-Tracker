import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Rbac } from '@/core/security/rbac-service';
import { RoleGate, AccessDenied } from '../ui/role-gate';
import { RoleCapabilitiesPanel } from '../ui/role-capabilities';
import type { ServerSession } from '@/core/security/auth/session-client';

function signInAs(role: 'hiker' | 'guide' | 'rescuer' | 'admin', isMfaVerified = false) {
  const session: ServerSession = {
    user: {
      id: `usr-${role}`,
      email: `${role}@treeline.app`,
      displayName: `Тест ${role}`,
      role,
      isAnonymous: false,
      isMfaVerified,
    },
    accessToken: 'token',
    accessTokenExpiresAt: Date.now() + 900_000,
    refreshTokenExpiresAt: Date.now() + 86_400_000,
  };

  Rbac.applyServerSession(session);
}

describe('Role-aware interface', () => {
  beforeEach(() => {
    localStorage.clear();
    signInAs('hiker');
  });

  it('hides an action the role cannot perform and explains why', () => {
    render(
      <RoleGate permission="canAccessSARAI">
        <div>секретный SAR-расчёт</div>
      </RoleGate>
    );

    expect(screen.queryByText('секретный SAR-расчёт')).toBeNull();
    const denied = screen.getByTestId('access-denied');
    expect(denied.textContent).toMatch(/не имеет этого права/i);
    expect(denied.textContent).toMatch(/Турист/);
  });

  it('shows the action for a role that holds the capability', () => {
    signInAs('rescuer', true);
    render(
      <RoleGate permission="canAccessSARAI">
        <div>секретный SAR-расчёт</div>
      </RoleGate>
    );

    expect(screen.getByText('секретный SAR-расчёт')).toBeTruthy();
    expect(screen.queryByTestId('access-denied')).toBeNull();
  });

  it('keeps MFA-gated capabilities closed for an unverified rescuer', () => {
    signInAs('rescuer', false);
    render(
      <RoleGate permission="canAccessSARAI">
        <div>секретный SAR-расчёт</div>
      </RoleGate>
    );

    expect(screen.queryByText('секретный SAR-расчёт')).toBeNull();
    expect(screen.getByTestId('access-denied').textContent).toMatch(/MFA/);
  });

  it('renders the role matrix with the current role highlighted', () => {
    signInAs('guide');
    render(<RoleCapabilitiesPanel />);

    expect(screen.getByTestId('role-capabilities').textContent).toMatch(/Инструктор/);
    // Capabilities the guide holds are marked as granted.
    const routeCapability = document.querySelector('[data-permission="canDrawRoute"]');
    expect(routeCapability?.getAttribute('data-granted')).toBe('true');
    const sarCapability = document.querySelector('[data-permission="canAccessSARAI"]');
    expect(sarCapability?.getAttribute('data-granted')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: /матрицу ролей/i }));
    const matrix = screen.getByTestId('role-matrix');
    expect(matrix.textContent).toContain('Турист');
    expect(matrix.textContent).toContain('Админ');
    expect(matrix.textContent).toContain('Управление ролями');
  });

  it('renders a standalone access-denied panel', () => {
    render(<AccessDenied reason="Нужна роль спасателя" />);
    expect(screen.getByTestId('access-denied').textContent).toMatch(/Нужна роль спасателя/);
  });

  it('does not offer role switching from the client', () => {
    expect(Rbac.canRoleChangeFromClient()).toBe(false);
    signInAs('admin', true);
    expect(Rbac.getSession().role).toBe('admin');
    expect(Rbac.hasPermission('canManageRoles')).toBe(true);

    signInAs('hiker');
    expect(Rbac.hasPermission('canManageRoles')).toBe(false);
  });
});
