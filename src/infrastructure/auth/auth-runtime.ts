/**
 * @fileoverview Auth Composition Root
 *
 * Wires the pure auth domain (core ports) to concrete adapters:
 * - JSON file persistence (`FileAuthStore`) under `TREELINE_DATA_DIR`
 * - Argon2id / scrypt password hashing
 * - HS256 signing keys resolved from the environment
 *
 * Secret handling rules:
 * - production: `AUTH_JWT_SECRET` (or `JWT_SECRET`) is mandatory, >= 32 characters, and the
 *   process fails loudly on first use if it is missing — never a hardcoded fallback
 * - development/test: a random 48-byte secret is generated once and persisted to
 *   `TREELINE_DATA_DIR/dev-jwt-secret` so local sessions survive restarts
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createAuthService, type AuthService, type AuthAuditEvent } from '@/core/security/auth/auth-service';
import { passwordHasher } from '@/core/security/auth/password';
import {
  buildResetLink,
  readMailConfig,
  renderResetLetter,
  sendMail,
  validateMailConfig,
  type MailConfig,
} from './mail-delivery';
import { resolveDataDirectory } from '@/infrastructure/config/paths';
import { FileAuthStore } from './file-auth-store';

const MIN_SECRET_LENGTH = 32;
const ISSUER_HINT = 'treeline-auth';

function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

function toKey(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

function readDevSecretFile(dataDirectory: string): string {
  const secretPath = path.join(dataDirectory, 'dev-jwt-secret');
  try {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= MIN_SECRET_LENGTH) return existing;
  } catch {
    // fall through and create a new one
  }

  const generated = crypto.randomBytes(48).toString('base64url');
  try {
    fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(secretPath, generated, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    console.warn(
      '[auth] Не удалось сохранить dev-секрет подписи, сессии не выживут перезапуск:',
      (error as Error).message
    );
  }
  return generated;
}

/**
 * Resolves the signing key material. Returns the same object shape the auth service expects
 * and never exposes the secret itself.
 */
export function resolveSigningKeys(): { current: Uint8Array; previous?: Uint8Array } {
  const configured = process.env.AUTH_JWT_SECRET ?? process.env.JWT_SECRET;
  const previousConfigured = process.env.AUTH_JWT_SECRET_PREVIOUS;

  if (configured && configured.trim().length > 0) {
    if (configured.length < MIN_SECRET_LENGTH) {
      throw new Error(
        `[auth] ${ISSUER_HINT}: секрет подписи сессий должен содержать минимум ${MIN_SECRET_LENGTH} символов`
      );
    }
    return {
      current: toKey(configured),
      previous:
        previousConfigured && previousConfigured.length >= MIN_SECRET_LENGTH
          ? toKey(previousConfigured)
          : undefined,
    };
  }

  if (isProduction()) {
    throw new Error(
      '[auth] AUTH_JWT_SECRET не задан. Сгенерируйте секрет (>= 32 символов) и передайте его через окружение.'
    );
  }

  return { current: toKey(readDevSecretFile(resolveDataDirectory())) };
}

function auditLogger(event: AuthAuditEvent): void {
  console.info(`[auth-audit] ${JSON.stringify({ ...event, at: new Date().toISOString() })}`);
}

function passwordResetDelivery(): (user: { email: string | null; id: string }, token: string) => void {
  const config = readMailConfig();
  const effective: MailConfig =
    config.provider === 'none' && !isProduction() ? { ...config, provider: 'console' } : config;

  for (const problem of validateMailConfig(effective)) {
    console.error(`[auth] ${problem}`);
  }

  return (user, token) => {
    if (!user.email) {
      console.warn('[auth] У аккаунта нет адреса почты: ссылку восстановления доставить некуда.');
      return;
    }

    const link = buildResetLink(effective.appUrl, token);
    const letter = renderResetLetter(link);

    void sendMail(effective, { to: user.email, ...letter })
      .then((result) => {
        if (!result.sent) {
          console.error(`[auth] Письмо о восстановлении не отправлено (${user.email}): ${result.error}`);
        }
      })
      .catch((error) => console.error('[auth] Сбой отправки письма:', error));
  };
}

function buildService(): AuthService {
  const dataDirectory = resolveDataDirectory();
  return createAuthService({
    store: new FileAuthStore(dataDirectory),
    passwordHasher,
    signingKeys: resolveSigningKeys(),
    allowSelfRoleSelection:
      (process.env.AUTH_ALLOW_ROLE_SELECTION ?? String(!isProduction())).trim() !== 'false',
    firstUserBecomesAdmin: (process.env.AUTH_BOOTSTRAP_FIRST_ADMIN ?? 'true').trim() !== 'false',
    onAuditEvent: auditLogger,
    onPasswordResetToken: passwordResetDelivery(),
  });
}

declare global {
  // eslint-disable-next-line no-var
  var __treeline_auth_service__: AuthService | undefined;
}

/**
 * Lazily built process-wide auth service (survives Next.js hot reloads in development).
 * Resolution is deferred so `next build` never requires production secrets at build time.
 */
export function getAuthService(): AuthService {
  if (!globalThis.__treeline_auth_service__) {
    globalThis.__treeline_auth_service__ = buildService();
  }
  return globalThis.__treeline_auth_service__;
}
