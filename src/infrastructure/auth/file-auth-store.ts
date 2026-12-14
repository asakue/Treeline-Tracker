/**
 * @fileoverview Durable File-Backed Auth Store
 *
 * Stores accounts, refresh-token families and password-reset tickets in a single JSON
 * document under `TREELINE_DATA_DIR` (default `.data/`).
 *
 * Guarantees:
 * - atomic persistence (write to `<file>.tmp`, then `rename`) so a crash never truncates state
 * - serialized mutations (one writer at a time) so concurrent requests cannot interleave
 * - corruption recovery: an unreadable document is preserved as `<file>.corrupt-<ts>` and the
 *   store starts empty instead of failing every authentication request afterwards
 *
 * This adapter is intentionally replaceable: it implements the `AuthStore` port, so moving
 * to PostgreSQL later touches this file only.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AuthStore,
  AuthUserRecord,
  PasswordResetRecord,
  RefreshTokenRecord,
} from '@/core/security/auth/auth-store';

interface AuthDocument {
  version: 1;
  users: AuthUserRecord[];
  refreshTokens: RefreshTokenRecord[];
  passwordResets: PasswordResetRecord[];
}

const DOCUMENT_VERSION = 1;

function emptyDocument(): AuthDocument {
  return { version: DOCUMENT_VERSION, users: [], refreshTokens: [], passwordResets: [] };
}

function isAuthDocument(value: unknown): value is AuthDocument {
  if (!value || typeof value !== 'object') return false;
  const doc = value as Partial<AuthDocument>;
  return doc.version === DOCUMENT_VERSION && Array.isArray(doc.users) && Array.isArray(doc.refreshTokens);
}

export class FileAuthStore implements AuthStore {
  private readonly filePath: string;
  private readonly directory: string;
  private document: AuthDocument | null = null;
  private loadPromise: Promise<AuthDocument> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(dataDirectory: string, fileName = 'auth-store.json') {
    this.directory = dataDirectory;
    this.filePath = path.join(dataDirectory, fileName);
  }

  private async load(): Promise<AuthDocument> {
    if (this.document) return this.document;
    if (!this.loadPromise) {
      this.loadPromise = this.readDocument();
    }
    this.document = await this.loadPromise;
    return this.document;
  }

  private async readDocument(): Promise<AuthDocument> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isAuthDocument(parsed)) throw new Error('UNSUPPORTED_DOCUMENT_SHAPE');
      if (!Array.isArray(parsed.passwordResets)) parsed.passwordResets = [];
      return parsed;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return emptyDocument();

      // Preserve the damaged document for forensics, then continue with empty state.
      try {
        await fs.rename(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
      } catch {
        // ignore: disk may be read-only; authentication must still work from memory
      }
      console.error('[auth-store] Не удалось прочитать хранилище учётных записей:', (error as Error).message);
      return emptyDocument();
    }
  }

  private async persist(document: AuthDocument): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
    const temporaryPath = `${this.filePath}.tmp`;
    const payload = JSON.stringify(document, null, 2);
    await fs.writeFile(temporaryPath, payload, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temporaryPath, this.filePath);
  }

  /** Serializes a read-modify-write cycle against the in-process document. */
  private mutate<T>(mutator: (document: AuthDocument) => T | Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const document = await this.load();
      const result = await mutator(document);
      await this.persist(document);
      return result;
    };

    const chained = this.writeQueue.then(run, run);
    this.writeQueue = chained.then(
      () => undefined,
      () => undefined
    );
    return chained;
  }

  async getUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const document = await this.load();
    return document.users.find((user) => user.email === email) ?? null;
  }

  async getUserById(id: string): Promise<AuthUserRecord | null> {
    const document = await this.load();
    return document.users.find((user) => user.id === id) ?? null;
  }

  async createUser(user: AuthUserRecord): Promise<AuthUserRecord> {
    return this.mutate((document) => {
      if (document.users.some((existing) => existing.email === user.email || existing.id === user.id)) {
        throw new Error('EMAIL_ALREADY_EXISTS');
      }
      document.users.push(user);
      return user;
    });
  }

  async saveUser(user: AuthUserRecord): Promise<AuthUserRecord> {
    return this.mutate((document) => {
      const index = document.users.findIndex((existing) => existing.id === user.id);
      if (index === -1) {
        document.users.push(user);
      } else {
        document.users[index] = user;
      }
      return user;
    });
  }

  async deleteUser(userId: string): Promise<boolean> {
    return this.mutate((document) => {
      const before = document.users.length;
      document.users = document.users.filter((user) => user.id !== userId);
      document.refreshTokens = document.refreshTokens.filter((token) => token.userId !== userId);
      document.passwordResets = document.passwordResets.filter((reset) => reset.userId !== userId);
      return document.users.length !== before;
    });
  }

  async countRegisteredUsers(): Promise<number> {
    const document = await this.load();
    return document.users.filter((user) => !user.isAnonymous).length;
  }

  async createRefreshToken(record: RefreshTokenRecord): Promise<void> {
    await this.mutate((document) => {
      document.refreshTokens.push(record);
    });
  }

  async findRefreshToken(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const document = await this.load();
    return document.refreshTokens.find((record) => record.tokenHash === tokenHash) ?? null;
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    await this.mutate((document) => {
      const index = document.refreshTokens.findIndex((existing) => existing.tokenHash === record.tokenHash);
      if (index === -1) {
        document.refreshTokens.push(record);
      } else {
        document.refreshTokens[index] = record;
      }
    });
  }

  async revokeRefreshFamily(familyId: string, revokedAt: number): Promise<void> {
    await this.mutate((document) => {
      for (const record of document.refreshTokens) {
        if (record.familyId === familyId && record.revokedAt === null) {
          record.revokedAt = revokedAt;
        }
      }
    });
  }

  async revokeAllRefreshTokens(userId: string, revokedAt: number): Promise<void> {
    await this.mutate((document) => {
      for (const record of document.refreshTokens) {
        if (record.userId === userId && record.revokedAt === null) {
          record.revokedAt = revokedAt;
        }
      }
    });
  }

  async purgeExpiredRefreshTokens(now: number): Promise<number> {
    return this.mutate((document) => {
      const before = document.refreshTokens.length;
      document.refreshTokens = document.refreshTokens.filter((record) => record.expiresAt > now);
      document.passwordResets = document.passwordResets.filter(
        (record) => record.expiresAt > now && record.usedAt === null
      );
      return before - document.refreshTokens.length;
    });
  }

  async createPasswordReset(record: PasswordResetRecord): Promise<void> {
    await this.mutate((document) => {
      document.passwordResets.push(record);
    });
  }

  async findPasswordReset(tokenHash: string): Promise<PasswordResetRecord | null> {
    const document = await this.load();
    return document.passwordResets.find((record) => record.tokenHash === tokenHash) ?? null;
  }

  async savePasswordReset(record: PasswordResetRecord): Promise<void> {
    await this.mutate((document) => {
      const index = document.passwordResets.findIndex((existing) => existing.id === record.id);
      if (index === -1) {
        document.passwordResets.push(record);
      } else {
        document.passwordResets[index] = record;
      }
    });
  }
}
