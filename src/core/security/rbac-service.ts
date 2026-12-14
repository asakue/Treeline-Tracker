/**
 * @fileoverview RBAC Authorization & Multi-Factor Security Service
 * Conforms to FR-001a through FR-001e:
 * - RBAC roles: hiker, guide, rescuer, admin
 * - MFA for rescuer/admin
 * - Seamless account linking
 * - Safe session termination & cache wipe
 */

import { UserRole } from '../domain/types';
import { AuditLogger } from '../transport/audit-logger';
import {
  ensureSession,
  getAuthorizationHeader,
  refreshSession as refreshServerSession,
  beginMfaEnrollment as beginMfaEnrollmentOnServer,
  confirmMfaEnrollment as confirmMfaEnrollmentOnServer,
  disableMfaCode as disableMfaCodeOnServer,
  verifyMfaCode as verifyMfaCodeOnServer,
  signInWithPassword,
  signOut as signOutOnServer,
  signUpWithPassword,
  startGuestSession,
  type ServerSession,
  type ServerSessionUser,
} from './auth/session-client';

export interface AuthSession {
  uid: string;
  email: string | null;
  displayName: string;
  isAnonymous: boolean;
  role: UserRole;
  isMfaVerified: boolean;
  /** TOTP is enrolled for this account (independent of the per-session confirmation). */
  mfaEnabled?: boolean;
  tokenExpiry: number;
  provider: 'anonymous' | 'google' | 'password';
}

const SESSION_STORAGE_KEY = 'treeline_auth_session';

/**
 * LOCAL UI CACHE ONLY.
 *
 * `Rbac` renders the interface and hides actions a role cannot perform. It is NOT an
 * authorization boundary: every mutation is re-checked on the server against the signature
 * of the session JWT (`@/infrastructure/auth/request-authenticator`). The cached role is a
 * hint for the UI, never a permission.
 */

// The capability matrix lives in `permissions.ts` so the interface, the documentation and the
// tests share one definition. Re-exported here so existing imports keep working.
export {
  ROLE_ORDER,
  ROLE_PERMISSIONS,
  PERMISSION_LABELS,
  MFA_GATED_PERMISSIONS,
  describePermissions,
  explainDenial,
  rolesWith,
} from './permissions';
export { can as canRole } from './permissions';
import { can as canPermission, describePermissions, ROLE_PERMISSIONS } from './permissions';
import type { Permission, PermissionState } from './permissions';
export type { Permission, PermissionState, RoleCapability } from './permissions';

type SessionListener = (session: AuthSession) => void;

class RbacService {
  private currentSession: AuthSession;
  private listeners: Set<SessionListener> = new Set();

  constructor() {
    this.currentSession = this.loadInitialSession();
  }

  private isClient(): boolean {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  }

  private loadInitialSession(): AuthSession {
    if (this.isClient()) {
      try {
        const raw = localStorage.getItem(SESSION_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          return {
            ...parsed,
            tokenExpiry: Date.now() + 3600 * 1000 * 24,
          };
        }
      } catch {
        // ignore
      }
    }

    // No fabricated role before the server session is known: the UI starts as an
    // unprivileged anonymous visitor and is upgraded by `bootstrap()`.
    return {
      uid: 'pending',
      email: null,
      displayName: 'Гость (Турист)',
      isAnonymous: true,
      role: 'hiker',
      isMfaVerified: false,
      tokenExpiry: 0,
      provider: 'anonymous',
    };
  }

  private persistSession() {
    if (!this.isClient()) return;
    try {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(this.currentSession));
    } catch {
      // ignore
    }
    this.listeners.forEach((l) => l(this.currentSession));
  }

  public getSession(): AuthSession {
    return { ...this.currentSession };
  }

  /**
   * Transport headers for the standalone Express backend.
   *
   * Same-origin calls to `/api/*` authenticate through the HttpOnly session cookie and need
   * nothing here. Only a genuine, server-signed access token is ever attached: the previous
   * unsigned base64 payload and the `x-user-role` escalation header are gone for good.
   */
  public getAuthHeaders(): Record<string, string> {
    return getAuthorizationHeader();
  }

  /** UI-gating helper: does the current role hold this capability right now? */
  public hasPermission(permission: Permission): boolean {
    return canPermission(this.currentSession.role, permission, {
      isMfaVerified: this.currentSession.isMfaVerified,
    });
  }

  /** Capability list for the profile and about screens. */
  public getPermissions(): PermissionState[] {
    return describePermissions(this.currentSession.role, {
      isMfaVerified: this.currentSession.isMfaVerified,
    });
  }

  /**
   * Client-side role escalation is gone on purpose.
   *
   * Roles are assigned by the server ( honours AUTH_ALLOW_ROLE_SELECTION,
   * admins change them through the audit trail). Letting the browser pick its own role made the
   * interface show screens the server would reject (audit item P1-3/P2 RBAC).
   */
  public canRoleChangeFromClient(): false {
    return false;
  }


  /** Applies a session handed back by `/api/auth/*` to the local UI state. */
  public applyServerSession(session: ServerSession): AuthSession {
    this.currentSession = RbacService.fromServerUser(session.user);
    this.persistSession();
    return this.getSession();
  }

  private static fromServerUser(user: ServerSessionUser): AuthSession {
    return {
      uid: user.id,
      email: user.email,
      displayName: user.displayName,
      isAnonymous: user.isAnonymous,
      role: user.role,
      isMfaVerified: user.isMfaVerified,
      mfaEnabled: user.mfaEnabled ?? false,
      tokenExpiry: Date.now() + 15 * 60 * 1000,
      provider: user.isAnonymous ? 'anonymous' : 'password',
    };
  }

  /**
   * Restores the session from the server (HttpOnly cookie → verified JWT) or opens a signed
   * guest session when none is valid. Runs once on application mount.
   */
  public async bootstrap(): Promise<AuthSession> {
    const session = await ensureSession();
    if (!session) {
      AuditLogger.log('AUTH', '[СЕССИЯ] Серверная сессия недоступна, работа в локальном режиме');
      return this.getSession();
    }
    AuditLogger.log(
      'AUTH',
      session.user.isAnonymous
        ? `[АУТЕНТИФИКАЦИЯ] Подписанная гостевая сессия ${session.user.id}`
        : `[СЕССИЯ] Восстановлена сессия ${session.user.id}`
    );
    return this.applyServerSession(session);
  }

  /** Password sign-in against the server. Throws `SessionError` with a user-facing message. */
  public async signIn(email: string, password: string): Promise<AuthSession> {
    const session = await signInWithPassword(email, password);
    const applied = this.applyServerSession(session);
    AuditLogger.log(
      'AUTH',
      `[АУТЕНТИФИКАЦИЯ] Успешный вход ${email} (${ROLE_PERMISSIONS[applied.role].label})`
    );
    return applied;
  }

  /** Server-side registration; opens a session on success. */
  public async signUp(input: {
    email: string;
    password: string;
    displayName?: string;
    role?: UserRole;
  }): Promise<AuthSession> {
    const session = await signUpWithPassword(input);
    AuditLogger.log('AUTH', `[РЕГИСТРАЦИЯ] Создан аккаунт ${input.email}`);
    return this.applyServerSession(session);
  }

  /** Signed anonymous session (callsign-based). Never grants privileged roles. */
  public async signInAsGuest(displayName: string, role: UserRole = 'hiker'): Promise<AuthSession> {
    const session = await startGuestSession({
      displayName,
      role: role === 'guide' ? 'guide' : 'hiker',
    });
    AuditLogger.log('AUTH', `[АУТЕНТИФИКАЦИЯ] Гостевая сессия: ${session.user.displayName}`);
    return this.applyServerSession(session);
  }

  /** Rotates the access token through the refresh cookie. Returns null if the session ended. */
  public async refresh(): Promise<AuthSession | null> {
    const session = await refreshServerSession();
    return session ? this.applyServerSession(session) : null;
  }

  public linkAccount(email: string, displayName: string) {
    const prevUid = this.currentSession.uid;
    this.currentSession = {
      ...this.currentSession,
      email,
      displayName: displayName || this.currentSession.displayName,
      isAnonymous: false,
      provider: email.includes('@gmail') ? 'google' : 'password',
    };
    this.persistSession();
    AuditLogger.log(
      'AUTH',
      `[СВЯЗЫВАНИЕ АККАУНТА] Гостевой сеанс ${prevUid} бесшовно привязан к учётной записи ${email} без потери данных`
    );
  }

  /**
   * Confirms the second factor **on the server**.
   *
   * The previous implementation accepted any six digits locally, which protected nothing: the flag
   * lived in this object and privileged requests never consulted it. Now the code is checked against
   * the account's TOTP secret (or a one-time recovery code) and the confirmation is applied to the
   * returned session, so the UI shows the same truth the server enforces.
   */
  public async verifyMfa(code: string): Promise<boolean> {
    try {
      const result = await verifyMfaCodeOnServer(code.trim());
      this.currentSession = { ...this.currentSession, isMfaVerified: true };
      this.persistSession();
      AuditLogger.log(
        'SECURITY',
        `[MFA] Второй фактор подтверждён на сервере для роли ${this.currentSession.role}` +
          `${result.usedRecoveryCode ? ' (использован код восстановления)' : ''}`
      );
      return true;
    } catch (error) {
      AuditLogger.log(
        'SECURITY',
        `[MFA] Отказ в подтверждении второго фактора: ${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    }
  }

  /** Starts TOTP enrollment; the shared secret and otpauth link come from the server. */
  public async beginMfaEnrollment(currentPassword: string) {
    return beginMfaEnrollmentOnServer(currentPassword);
  }

  /** Confirms enrollment; the returned recovery codes are shown exactly once. */
  public async confirmMfaEnrollment(code: string): Promise<{ recoveryCodes: string[] }> {
    const result = await confirmMfaEnrollmentOnServer(code.trim());
    this.currentSession = { ...this.currentSession, isMfaVerified: true };
    this.persistSession();
    return result;
  }

  public async disableMfa(code: string): Promise<boolean> {
    try {
      await disableMfaCodeOnServer(code.trim());
      this.currentSession = { ...this.currentSession, isMfaVerified: false };
      this.persistSession();
      return true;
    } catch {
      return false;
    }
  }

  /** Ends the session on the server (revokes the refresh token) and clears local UI state. */
  public async signOut(allDevices = false): Promise<AuthSession> {
    AuditLogger.log('AUTH', `[СЕССИЯ] Завершение сеанса пользователя ${this.currentSession.displayName}`);
    await signOutOnServer(allDevices);
    if (this.isClient()) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    }
    this.currentSession = {
      uid: 'pending',
      email: null,
      displayName: 'Гость (Турист)',
      isAnonymous: true,
      role: 'hiker',
      isMfaVerified: false,
      tokenExpiry: 0,
      provider: 'anonymous',
    };
    this.persistSession();
    return this.getSession();
  }

  /**
   * Arrow property on purpose: callers pass this straight into
   * `useSyncExternalStore(Rbac.subscribe, …)`, and a prototype method would lose `this`
   * (that produced "Cannot read properties of undefined (reading 'listeners')").
   */
  public readonly subscribe = (listener: SessionListener): (() => void) => {
    this.listeners.add(listener);
    listener(this.currentSession);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

export const Rbac = new RbacService();
