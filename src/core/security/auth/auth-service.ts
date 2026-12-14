/**
 * @fileoverview Auth Service — the single deep facade for identity on the Next.js server.
 *
 * Responsibilities (all behind one narrow interface):
 * - registration, password login, anonymous guest sessions
 * - refresh-token rotation with replay (reuse) detection and family revocation
 * - logout (single device / all devices)
 * - verification of a presented access token against the account store
 * - password reset request/confirm
 *
 * Non-responsibilities: HTTP parsing, cookies, rate limiting. Those belong to the
 * route handlers and `api-security.ts`, which keeps this module pure and testable.
 */

import crypto from 'node:crypto';
import type { UserRole } from '@/core/domain/types';
import type {
  AuthStore,
  AuthUserRecord,
  PasswordResetRecord,
  RefreshTokenRecord,
} from './auth-store';
import type { PasswordHasher } from './password';
import { verifyAgainstDecoyHash } from './password';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  createRefreshToken,
  hashRefreshToken,
  isWellFormedRefreshToken,
  isUserRole,
  normalizeEmail,
  sanitizeDisplayName,
  signAccessToken,
  verifyAccessToken,
  type AccessTokenClaims,
} from './tokens';

export type AuthErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_CREDENTIALS'
  | 'EMAIL_TAKEN'
  | 'ACCOUNT_LOCKED'
  | 'ACCOUNT_DISABLED'
  | 'FORBIDDEN_ROLE'
  | 'INVALID_REFRESH_TOKEN'
  | 'INVALID_RESET_TOKEN';

const ERROR_STATUS: Record<AuthErrorCode, number> = {
  VALIDATION_ERROR: 400,
  INVALID_CREDENTIALS: 401,
  EMAIL_TAKEN: 409,
  ACCOUNT_LOCKED: 429,
  ACCOUNT_DISABLED: 403,
  FORBIDDEN_ROLE: 403,
  INVALID_REFRESH_TOKEN: 401,
  INVALID_RESET_TOKEN: 400,
};

export class AuthError extends Error {
  readonly code: AuthErrorCode;
  readonly status: number;

  constructor(code: AuthErrorCode, message: string) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.status = ERROR_STATUS[code];
  }
}

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;
/** Roles a brand-new public account may request for itself. */
const SELF_ASSIGNABLE_ROLES: readonly UserRole[] = ['hiker', 'guide'];
const MINUTE = 60 * 1000;

export interface PublicUser {
  id: string;
  email: string | null;
  displayName: string;
  role: UserRole;
  isAnonymous: boolean;
  isMfaVerified: boolean;
  createdAt: number;
}

export interface IssuedSession {
  user: PublicUser;
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
}

export interface ClientContext {
  userAgent?: string | null;
  ipAddress?: string | null;
}

export interface AuthServiceDeps {
  store: AuthStore;
  passwordHasher: PasswordHasher;
  signingKeys: { current: Uint8Array; previous?: Uint8Array };
  now?: () => number;
  /** Allows guests/sign-ups to pick `guide` (mutating but non-privileged). Off in production. */
  allowSelfRoleSelection?: boolean;
  /** The very first account on an empty deployment becomes `admin` (bootstrap). */
  firstUserBecomesAdmin?: boolean;
  maxFailedLogins?: number;
  lockoutMs?: number;
  passwordResetTtlMs?: number;
  onPasswordResetToken?: (user: PublicUser, rawToken: string) => void | Promise<void>;
  onAuditEvent?: (event: AuthAuditEvent) => void;
}

export type AuthAuditEvent =
  | { type: 'LOGIN_SUCCESS'; userId: string; ipAddress: string | null }
  | { type: 'LOGIN_FAILED'; email: string; ipAddress: string | null }
  | { type: 'ACCOUNT_LOCKED'; userId: string }
  | { type: 'ACCOUNT_CREATED'; userId: string; role: UserRole }
  | { type: 'GUEST_SESSION'; userId: string }
  | { type: 'TOKEN_REUSE_DETECTED'; userId: string; familyId: string }
  | { type: 'LOGOUT'; userId: string; allDevices: boolean }
  | { type: 'PASSWORD_RESET_REQUESTED'; userId: string | null }
  | { type: 'PASSWORD_RESET_COMPLETED'; userId: string };

export interface AuthService {
  register(input: {
    email: string;
    password: string;
    displayName?: string;
    role?: UserRole;
  }, context?: ClientContext): Promise<IssuedSession>;
  login(input: { email: string; password: string }, context?: ClientContext): Promise<IssuedSession>;
  createGuestSession(input?: { displayName?: string; role?: UserRole }, context?: ClientContext): Promise<IssuedSession>;
  refresh(rawRefreshToken: string, context?: ClientContext): Promise<IssuedSession>;
  logout(rawRefreshToken: string | null, options?: { allDevices?: boolean; userId?: string }): Promise<void>;
  resolveAccessToken(token: string): Promise<PublicUser | null>;
  requestPasswordReset(email: string): Promise<{ requested: true }>;
  resetPassword(input: { token: string; password: string }): Promise<void>;
}

function toPublicUser(user: AuthUserRecord): PublicUser {
  return {
    id: user.id,
    email: user.isAnonymous ? null : user.email,
    displayName: user.displayName,
    role: user.role,
    isAnonymous: user.isAnonymous,
    isMfaVerified: user.isMfaVerified,
    createdAt: user.createdAt,
  };
}

function assertPasswordPolicy(password: unknown): string {
  if (typeof password !== 'string') {
    throw new AuthError('VALIDATION_ERROR', 'Пароль обязателен');
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new AuthError('VALIDATION_ERROR', `Пароль должен содержать минимум ${PASSWORD_MIN_LENGTH} символов`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new AuthError('VALIDATION_ERROR', `Пароль должен быть короче ${PASSWORD_MAX_LENGTH} символов`);
  }
  return password;
}

function assertEmail(email: unknown): string {
  if (typeof email !== 'string') {
    throw new AuthError('VALIDATION_ERROR', 'E-mail обязателен');
  }
  const normalized = normalizeEmail(email);
  if (normalized.length < 5 || normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalized)) {
    throw new AuthError('VALIDATION_ERROR', 'Некорректный e-mail');
  }
  return normalized;
}

export function createAuthService(deps: AuthServiceDeps): AuthService {
  const {
    store,
    passwordHasher,
    signingKeys,
    now = () => Date.now(),
    allowSelfRoleSelection = false,
    firstUserBecomesAdmin = true,
    maxFailedLogins = 5,
    lockoutMs = 15 * MINUTE,
    passwordResetTtlMs = 30 * MINUTE,
    onPasswordResetToken,
    onAuditEvent,
  } = deps;

  const signingKeyList = signingKeys.previous
    ? [signingKeys.current, signingKeys.previous]
    : [signingKeys.current];

  const audit = (event: AuthAuditEvent): void => {
    try {
      onAuditEvent?.(event);
    } catch {
      // Auditing must never break authentication.
    }
  };

  async function issueSession(
    user: AuthUserRecord,
    context: ClientContext | undefined,
    familyId?: string
  ): Promise<IssuedSession> {
    const timestamp = now();
    const access = await signAccessToken(
      {
        uid: user.id,
        email: user.isAnonymous ? null : user.email,
        role: user.role,
        displayName: user.displayName,
        isAnonymous: user.isAnonymous,
        isMfaVerified: user.isMfaVerified,
      },
      signingKeys.current,
      Math.floor(timestamp / 1000)
    );

    const refresh = createRefreshToken();
    await store.createRefreshToken({
      id: crypto.randomUUID(),
      userId: user.id,
      familyId: familyId ?? crypto.randomUUID(),
      tokenHash: refresh.hash,
      createdAt: timestamp,
      expiresAt: timestamp + REFRESH_TOKEN_TTL_SECONDS * 1000,
      revokedAt: null,
      userAgent: context?.userAgent?.slice(0, 300) ?? null,
      ipAddress: context?.ipAddress?.slice(0, 60) ?? null,
    });
    await store.purgeExpiredRefreshTokens(timestamp);

    return {
      user: toPublicUser(user),
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt * 1000,
      refreshToken: refresh.raw,
      refreshTokenExpiresAt: timestamp + REFRESH_TOKEN_TTL_SECONDS * 1000,
    };
  }

  async function resolveRequestedRole(requested: unknown, isFirstUser: boolean): Promise<UserRole> {
    if (requested === undefined || requested === null) {
      return isFirstUser && firstUserBecomesAdmin ? 'admin' : 'hiker';
    }
    if (!isUserRole(requested)) {
      throw new AuthError('VALIDATION_ERROR', 'Неизвестная роль');
    }
    if (!SELF_ASSIGNABLE_ROLES.includes(requested)) {
      throw new AuthError('FORBIDDEN_ROLE', 'Эту роль нельзя назначить самостоятельно');
    }
    if (!allowSelfRoleSelection && requested !== 'hiker') {
      throw new AuthError('FORBIDDEN_ROLE', 'Выбор роли на этом сервере отключён');
    }
    if (isFirstUser && firstUserBecomesAdmin) return 'admin';
    return requested;
  }

  async function register(
    input: { email: string; password: string; displayName?: string; role?: UserRole },
    context?: ClientContext
  ): Promise<IssuedSession> {
    const email = assertEmail(input.email);
    const password = assertPasswordPolicy(input.password);

    if (await store.getUserByEmail(email)) {
      throw new AuthError('EMAIL_TAKEN', 'Аккаунт с таким e-mail уже существует');
    }

    const timestamp = now();
    const isFirstUser = (await store.countRegisteredUsers()) === 0;
    const role = await resolveRequestedRole(input.role, isFirstUser);

    const user: AuthUserRecord = {
      id: crypto.randomUUID(),
      email,
      displayName: sanitizeDisplayName(input.displayName ?? email.split('@')[0]),
      role,
      passwordHash: await passwordHasher.hash(password),
      isAnonymous: false,
      isActive: true,
      isMfaVerified: false,
      createdAt: timestamp,
      updatedAt: timestamp,
      lastLoginAt: timestamp,
      failedLoginCount: 0,
      lockedUntil: null,
    };

    try {
      await store.createUser(user);
    } catch {
      throw new AuthError('EMAIL_TAKEN', 'Аккаунт с таким e-mail уже существует');
    }

    audit({ type: 'ACCOUNT_CREATED', userId: user.id, role: user.role });
    return issueSession(user, context);
  }

  async function login(
    input: { email: string; password: string },
    context?: ClientContext
  ): Promise<IssuedSession> {
    const email = assertEmail(input.email);
    if (typeof input.password !== 'string' || input.password.length === 0) {
      throw new AuthError('INVALID_CREDENTIALS', 'Неверный e-mail или пароль');
    }

    const user = await store.getUserByEmail(email);
    const timestamp = now();

    if (!user || user.passwordHash === null) {
      // Equalize timing with a decoy hash so unknown accounts are not detectable.
      await verifyAgainstDecoyHash(input.password);
      audit({ type: 'LOGIN_FAILED', email, ipAddress: context?.ipAddress ?? null });
      throw new AuthError('INVALID_CREDENTIALS', 'Неверный e-mail или пароль');
    }

    if (user.lockedUntil !== null && user.lockedUntil > timestamp) {
      const retryAfterSeconds = Math.ceil((user.lockedUntil - timestamp) / 1000);
      const error = new AuthError(
        'ACCOUNT_LOCKED',
        `Слишком много попыток входа. Повторите через ${Math.ceil(retryAfterSeconds / 60)} мин.`
      );
      (error as AuthError & { retryAfterSeconds?: number }).retryAfterSeconds = retryAfterSeconds;
      throw error;
    }

    if (!user.isActive) {
      throw new AuthError('ACCOUNT_DISABLED', 'Аккаунт заблокирован администратором');
    }

    const passwordMatches = await passwordHasher.verify(input.password, user.passwordHash);
    if (!passwordMatches) {
      const failedLoginCount = user.failedLoginCount + 1;
      const shouldLock = failedLoginCount >= maxFailedLogins;
      await store.saveUser({
        ...user,
        failedLoginCount: shouldLock ? 0 : failedLoginCount,
        lockedUntil: shouldLock ? timestamp + lockoutMs : user.lockedUntil,
        updatedAt: timestamp,
      });
      if (shouldLock) {
        audit({ type: 'ACCOUNT_LOCKED', userId: user.id });
      }
      audit({ type: 'LOGIN_FAILED', email, ipAddress: context?.ipAddress ?? null });
      throw new AuthError('INVALID_CREDENTIALS', 'Неверный e-mail или пароль');
    }

    const rehash = passwordHasher.needsRehash(user.passwordHash)
      ? await passwordHasher.hash(input.password)
      : user.passwordHash;

    const updated = await store.saveUser({
      ...user,
      passwordHash: rehash,
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: timestamp,
      updatedAt: timestamp,
    });

    audit({ type: 'LOGIN_SUCCESS', userId: user.id, ipAddress: context?.ipAddress ?? null });
    return issueSession(updated, context);
  }

  async function createGuestSession(
    input?: { displayName?: string; role?: UserRole },
    context?: ClientContext
  ): Promise<IssuedSession> {
    const timestamp = now();
    const id = `anon_${crypto.randomUUID()}`;
    const requestedRole = input?.role;
    const role: UserRole =
      requestedRole !== undefined && isUserRole(requestedRole) && SELF_ASSIGNABLE_ROLES.includes(requestedRole)
        ? allowSelfRoleSelection
          ? requestedRole
          : 'hiker'
        : 'hiker';

    const user: AuthUserRecord = {
      id,
      email: `${id}@guest.treeline.invalid`,
      displayName: sanitizeDisplayName(input?.displayName, 'Гость (Турист)'),
      role,
      passwordHash: null,
      isAnonymous: true,
      isActive: true,
      isMfaVerified: false,
      createdAt: timestamp,
      updatedAt: timestamp,
      lastLoginAt: timestamp,
      failedLoginCount: 0,
      lockedUntil: null,
    };

    await store.createUser(user);
    audit({ type: 'GUEST_SESSION', userId: user.id });
    return issueSession(user, context);
  }

  async function refresh(rawRefreshToken: string, context?: ClientContext): Promise<IssuedSession> {
    if (!isWellFormedRefreshToken(rawRefreshToken)) {
      throw new AuthError('INVALID_REFRESH_TOKEN', 'Сессия недействительна, требуется повторный вход');
    }

    const timestamp = now();
    const tokenHash = hashRefreshToken(rawRefreshToken);
    const record = await store.findRefreshToken(tokenHash);
    if (!record) {
      throw new AuthError('INVALID_REFRESH_TOKEN', 'Сессия недействительна, требуется повторный вход');
    }

    // Replay detection: a reused rotated token means the secret leaked — kill the family.
    if (record.revokedAt !== null) {
      await store.revokeRefreshFamily(record.familyId, timestamp);
      audit({ type: 'TOKEN_REUSE_DETECTED', userId: record.userId, familyId: record.familyId });
      throw new AuthError('INVALID_REFRESH_TOKEN', 'Сессия недействительна, требуется повторный вход');
    }

    if (record.expiresAt <= timestamp) {
      await store.saveRefreshToken({ ...record, revokedAt: timestamp });
      throw new AuthError('INVALID_REFRESH_TOKEN', 'Срок действия сессии истёк');
    }

    const user = await store.getUserById(record.userId);
    if (!user || !user.isActive) {
      await store.revokeRefreshFamily(record.familyId, timestamp);
      throw new AuthError('INVALID_REFRESH_TOKEN', 'Сессия недействительна, требуется повторный вход');
    }

    await store.saveRefreshToken({ ...record, revokedAt: timestamp });
    return issueSession(user, context, record.familyId);
  }

  async function logout(
    rawRefreshToken: string | null,
    options?: { allDevices?: boolean; userId?: string }
  ): Promise<void> {
    const timestamp = now();

    if (options?.userId && options.allDevices) {
      await store.revokeAllRefreshTokens(options.userId, timestamp);
      audit({ type: 'LOGOUT', userId: options.userId, allDevices: true });
      return;
    }

    if (!isWellFormedRefreshToken(rawRefreshToken)) return;
    const record = await store.findRefreshToken(hashRefreshToken(rawRefreshToken));
    if (!record) return;

    if (options?.allDevices) {
      await store.revokeAllRefreshTokens(record.userId, timestamp);
    } else {
      await store.saveRefreshToken({ ...record, revokedAt: timestamp });
    }
    audit({ type: 'LOGOUT', userId: record.userId, allDevices: Boolean(options?.allDevices) });
  }

  async function resolveAccessToken(token: string): Promise<PublicUser | null> {
    const claims: AccessTokenClaims | null = await verifyAccessToken(token, signingKeyList);
    if (!claims) return null;

    // Re-check the account so deactivation and deletion revoke access immediately.
    const user = await store.getUserById(claims.uid);
    if (!user || !user.isActive) return null;

    return {
      id: user.id,
      email: user.isAnonymous ? null : user.email,
      displayName: user.displayName,
      role: user.role,
      isAnonymous: user.isAnonymous,
      isMfaVerified: user.isMfaVerified,
      createdAt: user.createdAt,
    };
  }

  async function requestPasswordReset(emailRaw: string): Promise<{ requested: true }> {
    const email = assertEmail(emailRaw);
    const user = await store.getUserByEmail(email);
    audit({ type: 'PASSWORD_RESET_REQUESTED', userId: user?.id ?? null });

    // Always the same outcome: never disclose whether an account exists.
    if (!user || user.isAnonymous || !user.isActive) {
      return { requested: true };
    }

    const timestamp = now();
    const { raw, hash } = createRefreshToken();
    const record: PasswordResetRecord = {
      id: crypto.randomUUID(),
      userId: user.id,
      tokenHash: hash,
      createdAt: timestamp,
      expiresAt: timestamp + passwordResetTtlMs,
      usedAt: null,
    };
    await store.createPasswordReset(record);

    try {
      await onPasswordResetToken?.(toPublicUser(user), raw);
    } catch {
      // Delivery failures must not leak account existence either.
    }
    return { requested: true };
  }

  async function resetPassword(input: { token: string; password: string }): Promise<void> {
    const password = assertPasswordPolicy(input.password);
    if (typeof input.token !== 'string' || input.token.length === 0) {
      throw new AuthError('INVALID_RESET_TOKEN', 'Ссылка восстановления недействительна');
    }

    const timestamp = now();
    const record = await store.findPasswordReset(hashRefreshToken(input.token));
    if (!record || record.usedAt !== null || record.expiresAt <= timestamp) {
      throw new AuthError('INVALID_RESET_TOKEN', 'Ссылка восстановления недействительна или истекла');
    }

    const user = await store.getUserById(record.userId);
    if (!user || !user.isActive) {
      throw new AuthError('INVALID_RESET_TOKEN', 'Ссылка восстановления недействительна или истекла');
    }

    await store.savePasswordReset({ ...record, usedAt: timestamp });
    await store.saveUser({
      ...user,
      passwordHash: await passwordHasher.hash(password),
      failedLoginCount: 0,
      lockedUntil: null,
      updatedAt: timestamp,
    });
    // Any stolen session for this account must not survive a password reset.
    await store.revokeAllRefreshTokens(user.id, timestamp);
    audit({ type: 'PASSWORD_RESET_COMPLETED', userId: user.id });
  }

  return {
    register,
    login,
    createGuestSession,
    refresh,
    logout,
    resolveAccessToken,
    requestPasswordReset,
    resetPassword,
  };
}

export const SESSION_ACCESS_TTL_SECONDS = ACCESS_TOKEN_TTL_SECONDS;
export const SESSION_REFRESH_TTL_SECONDS = REFRESH_TOKEN_TTL_SECONDS;
export type { RefreshTokenRecord };
