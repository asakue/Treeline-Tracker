/**
 * @fileoverview Session Token Primitives (JWT access tokens + opaque refresh tokens)
 *
 * Access tokens are signed HS256 JWTs compatible with the standalone Express backend
 * (`backend/src/auth/jwt.ts`), so one identity works for both API surfaces.
 * Refresh tokens are 256-bit opaque secrets; only their SHA-256 hash is persisted.
 *
 * This module is pure: the signing key is injected by the composition root and never
 * read from the environment here.
 */

import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { UserRole } from '@/core/domain/types';

export const ACCESS_TOKEN_ISSUER = 'treeline-tracker';
export const ACCESS_TOKEN_AUDIENCE = 'treeline-api';
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
export const REFRESH_TOKEN_BYTES = 32;

const USER_ROLES: readonly UserRole[] = ['hiker', 'guide', 'rescuer', 'admin'];
const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:@-]{1,100}$/;
const REFRESH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface AccessTokenClaims {
  uid: string;
  email: string | null;
  role: UserRole;
  displayName: string;
  isAnonymous: boolean;
  isMfaVerified: boolean;
  teams: string[];
  jti: string;
  issuedAt: number;
  expiresAt: number;
}

export interface SignAccessTokenInput {
  uid: string;
  email?: string | null;
  role: UserRole;
  displayName: string;
  isAnonymous?: boolean;
  isMfaVerified?: boolean;
  teams?: string[];
}

export function isUserRole(value: unknown): value is UserRole {
  return typeof value === 'string' && (USER_ROLES as readonly string[]).includes(value);
}

const RESERVED_IDENTIFIERS = new Set(['__proto__', 'constructor', 'prototype']);

export function isSafeIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    SAFE_ID_PATTERN.test(value) &&
    !RESERVED_IDENTIFIERS.has(value.toLowerCase())
  );
}

/** Removes control characters and clamps a display name to a safe length. */
export function sanitizeDisplayName(value: unknown, fallback = 'Турист'): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, 80);
  return cleaned.length > 0 ? cleaned : fallback;
}

/** Normalizes an e-mail address for storage and lookup (lowercase, trimmed, NFC). */
export function normalizeEmail(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase();
}

const cryptoKeyCache = new WeakMap<Uint8Array, Promise<CryptoKey>>();

/**
 * Imports the raw HMAC secret as a WebCrypto `CryptoKey` (cached per key instance).
 *
 * Besides being the fastest path for repeated verification, this keeps key material
 * realm-independent: `jose` validates keys with `instanceof`, which is unreliable for typed
 * arrays crossing realm boundaries (tests, workers, edge runtime).
 */
async function toKeyMaterial(key: Uint8Array): Promise<Uint8Array | CryptoKey> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return key; // extremely old runtimes: let jose validate the raw bytes

  let cached = cryptoKeyCache.get(key);
  if (!cached) {
    // Copy into a plain ArrayBuffer-backed view: `BufferSource` rejects shared/sliced buffers.
    const bytes = new Uint8Array(key.byteLength);
    bytes.set(key);
    cached = subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    cryptoKeyCache.set(key, cached);
  }
  return cached;
}

export async function signAccessToken(
  input: SignAccessTokenInput,
  signingKey: Uint8Array,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): Promise<{ token: string; expiresAt: number; jti: string }> {
  const jti = crypto.randomUUID();
  const expiresAt = nowSeconds + ACCESS_TOKEN_TTL_SECONDS;

  const token = await new SignJWT({
    email: input.email ?? null,
    role: input.role,
    displayName: sanitizeDisplayName(input.displayName),
    isAnonymous: Boolean(input.isAnonymous),
    isMfaVerified: Boolean(input.isMfaVerified),
    teams: input.teams ?? [],
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(input.uid)
    .setIssuer(ACCESS_TOKEN_ISSUER)
    .setAudience(ACCESS_TOKEN_AUDIENCE)
    .setJti(jti)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(expiresAt)
    .sign(await toKeyMaterial(signingKey));

  return { token, expiresAt, jti };
}

/**
 * Verifies an access token and maps it to sanitized claims.
 * Returns `null` for any signature, algorithm, audience, issuer, expiry or shape failure.
 */
export async function verifyAccessToken(
  token: string,
  signingKeys: readonly Uint8Array[],
  options?: { clockToleranceSeconds?: number }
): Promise<AccessTokenClaims | null> {
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096) return null;

  for (const key of signingKeys) {
    try {
      const { payload, protectedHeader } = await jwtVerify(token, await toKeyMaterial(key), {
        issuer: ACCESS_TOKEN_ISSUER,
        audience: ACCESS_TOKEN_AUDIENCE,
        algorithms: ['HS256'],
        clockTolerance: options?.clockToleranceSeconds ?? 5,
      });

      if (protectedHeader.alg !== 'HS256') return null;
      if (!isSafeIdentifier(payload.sub)) return null;
      if (!isUserRole(payload.role)) return null;
      if (typeof payload.jti !== 'string' || typeof payload.exp !== 'number') return null;
      if (typeof payload.iat !== 'number') return null;

      return {
        uid: payload.sub,
        email: typeof payload.email === 'string' ? payload.email.slice(0, 254) : null,
        role: payload.role,
        displayName: sanitizeDisplayName(payload.displayName),
        isAnonymous: payload.isAnonymous === true,
        isMfaVerified: payload.isMfaVerified === true,
        teams: Array.isArray(payload.teams)
          ? payload.teams.filter((team): team is string => isSafeIdentifier(team)).slice(0, 50)
          : [],
        jti: payload.jti,
        issuedAt: payload.iat,
        expiresAt: payload.exp,
      };
    } catch {
      // Try the previous (rotated) key, then fail closed.
    }
  }

  return null;
}

export function createRefreshToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
  return { raw, hash: hashRefreshToken(raw) };
}

export function hashRefreshToken(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function isWellFormedRefreshToken(value: unknown): value is string {
  return typeof value === 'string' && REFRESH_TOKEN_PATTERN.test(value);
}
