/**
 * @fileoverview Auth Persistence Ports (accounts, refresh-token families, password resets)
 *
 * The domain only knows these interfaces. Concrete adapters (file-backed JSON today,
 * SQL tomorrow) live in `src/infrastructure/auth/` so the auth logic stays testable
 * and storage-agnostic.
 */

import type { UserRole } from '@/core/domain/types';

export interface AuthUserRecord {
  id: string;
  /** Normalized (lowercase) e-mail. Anonymous guests get a synthetic address. */
  email: string;
  displayName: string;
  role: UserRole;
  /** `null` for anonymous guest accounts, which can never be logged into. */
  passwordHash: string | null;
  isAnonymous: boolean;
  isActive: boolean;
  isMfaVerified: boolean;
  /** Base32 TOTP secret. Present while an enrollment is pending or active. */
  totpSecret?: string | null;
  /** Set once the user confirmed a code: TOTP is active for this account. */
  totpEnabledAt?: number | null;
  /** Last TOTP step accepted, so a code cannot be replayed inside its own window. */
  lastTotpCounter?: number | null;
  /** SHA-256 of one-time recovery codes (never the codes themselves). */
  recoveryCodeHashes?: string[];
  /**
   * Second factor confirmed until this moment. Reset on every new login, so "verified"
   * belongs to a session and not to the account forever.
   */
  mfaVerifiedUntil?: number | null;
  createdAt: number;
  updatedAt: number;
  lastLoginAt: number | null;
  failedLoginCount: number;
  lockedUntil: number | null;
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  userAgent: string | null;
  ipAddress: string | null;
}

export interface PasswordResetRecord {
  id: string;
  userId: string;
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
}

export interface AuthStore {
  getUserByEmail(email: string): Promise<AuthUserRecord | null>;
  getUserById(id: string): Promise<AuthUserRecord | null>;
  createUser(user: AuthUserRecord): Promise<AuthUserRecord>;
  saveUser(user: AuthUserRecord): Promise<AuthUserRecord>;
  /**
   * Number of *registered* (password-backed) accounts.
   * Anonymous guests are excluded on purpose: they must never consume the bootstrap-admin slot.
   */
  countRegisteredUsers(): Promise<number>;
  /**
   * Removes the account and everything that belongs to it (refresh families, reset tickets).
   * Returns `true` when a record was actually deleted.
   */
  deleteUser(userId: string): Promise<boolean>;

  createRefreshToken(record: RefreshTokenRecord): Promise<void>;
  findRefreshToken(tokenHash: string): Promise<RefreshTokenRecord | null>;
  saveRefreshToken(record: RefreshTokenRecord): Promise<void>;
  revokeRefreshFamily(familyId: string, revokedAt: number): Promise<void>;
  revokeAllRefreshTokens(userId: string, revokedAt: number): Promise<void>;
  purgeExpiredRefreshTokens(now: number): Promise<number>;

  createPasswordReset(record: PasswordResetRecord): Promise<void>;
  findPasswordReset(tokenHash: string): Promise<PasswordResetRecord | null>;
  savePasswordReset(record: PasswordResetRecord): Promise<void>;
}

/** Reference adapter used by unit tests and by serverless deployments without disk. */
export class InMemoryAuthStore implements AuthStore {
  private users = new Map<string, AuthUserRecord>();
  private emailIndex = new Map<string, string>();
  private refreshTokens = new Map<string, RefreshTokenRecord>();
  private passwordResets = new Map<string, PasswordResetRecord>();

  async getUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const id = this.emailIndex.get(email);
    return id ? (this.users.get(id) ?? null) : null;
  }

  async getUserById(id: string): Promise<AuthUserRecord | null> {
    return this.users.get(id) ?? null;
  }

  async createUser(user: AuthUserRecord): Promise<AuthUserRecord> {
    if (this.emailIndex.has(user.email)) {
      throw new Error('EMAIL_ALREADY_EXISTS');
    }
    this.users.set(user.id, user);
    this.emailIndex.set(user.email, user.id);
    return user;
  }

  async saveUser(user: AuthUserRecord): Promise<AuthUserRecord> {
    this.users.set(user.id, user);
    this.emailIndex.set(user.email, user.id);
    return user;
  }

  async countRegisteredUsers(): Promise<number> {
    let registered = 0;
    for (const user of this.users.values()) {
      if (!user.isAnonymous) registered += 1;
    }
    return registered;
  }

  async deleteUser(userId: string): Promise<boolean> {
    const user = this.users.get(userId);
    if (!user) return false;

    this.users.delete(userId);
    this.emailIndex.delete(user.email);
    for (const [hash, record] of this.refreshTokens.entries()) {
      if (record.userId === userId) this.refreshTokens.delete(hash);
    }
    for (const [hash, record] of this.passwordResets.entries()) {
      if (record.userId === userId) this.passwordResets.delete(hash);
    }
    return true;
  }

  async createRefreshToken(record: RefreshTokenRecord): Promise<void> {
    this.refreshTokens.set(record.tokenHash, record);
  }

  async findRefreshToken(tokenHash: string): Promise<RefreshTokenRecord | null> {
    return this.refreshTokens.get(tokenHash) ?? null;
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    this.refreshTokens.set(record.tokenHash, record);
  }

  async revokeRefreshFamily(familyId: string, revokedAt: number): Promise<void> {
    for (const record of this.refreshTokens.values()) {
      if (record.familyId === familyId && record.revokedAt === null) {
        record.revokedAt = revokedAt;
      }
    }
  }

  async revokeAllRefreshTokens(userId: string, revokedAt: number): Promise<void> {
    for (const record of this.refreshTokens.values()) {
      if (record.userId === userId && record.revokedAt === null) {
        record.revokedAt = revokedAt;
      }
    }
  }

  async purgeExpiredRefreshTokens(now: number): Promise<number> {
    let removed = 0;
    for (const [hash, record] of this.refreshTokens.entries()) {
      if (record.expiresAt <= now) {
        this.refreshTokens.delete(hash);
        removed += 1;
      }
    }
    return removed;
  }

  async createPasswordReset(record: PasswordResetRecord): Promise<void> {
    this.passwordResets.set(record.tokenHash, record);
  }

  async findPasswordReset(tokenHash: string): Promise<PasswordResetRecord | null> {
    return this.passwordResets.get(tokenHash) ?? null;
  }

  async savePasswordReset(record: PasswordResetRecord): Promise<void> {
    this.passwordResets.set(record.tokenHash, record);
  }
}
