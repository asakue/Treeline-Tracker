/**
 * @fileoverview RFC 6238 TOTP and recovery codes — the second factor, verified on the server.
 *
 * Why this exists: the interface used to accept *any* six-digit code for privileged roles, which
 * looks like MFA but protects nothing. A public deployment needs the real thing: a shared secret per
 * account, a time window verified with HMAC, replay protection, and one-time recovery codes.
 *
 * Design rules kept from the rest of the auth module: no I/O, no dependencies, injectable clock, and
 * every comparison is constant-time.
 */

import crypto from 'node:crypto';

export const TOTP_DIGITS = 6;
export const TOTP_STEP_SECONDS = 30;
/** Accepted drift: one step back and one forward covers clock skew on phones. */
export const TOTP_WINDOW = 1;
/** 160 bits, as recommended by RFC 4226 §4 for HMAC-SHA1. */
const SECRET_BYTES = 20;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const RECOVERY_CODE_COUNT = 8;

/** Base32 (RFC 4648, no padding) — the format authenticator apps expect. */
export function base32Encode(buffer: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string): Uint8Array {
  const clean = input.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];

  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) throw new Error('INVALID_BASE32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** Fresh shared secret, base32-encoded for the QR/otpauth URL. */
export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(SECRET_BYTES));
}

function hotp(secret: Uint8Array, counter: number, digits = TOTP_DIGITS): string {
  const buffer = Buffer.alloc(8);
  buffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buffer.writeUInt32BE(counter >>> 0, 4);

  const digest = crypto.createHmac('sha1', secret).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);

  return String(binary % 10 ** digits).padStart(digits, '0');
}

export function totpCounter(timeMs: number, stepSeconds = TOTP_STEP_SECONDS): number {
  return Math.floor(timeMs / 1000 / stepSeconds);
}

/** The code an authenticator app shows at `timeMs` — also used by tests and support tooling. */
export function totpCode(secret: string, timeMs: number, stepSeconds = TOTP_STEP_SECONDS): string {
  return hotp(base32Decode(secret), totpCounter(timeMs, stepSeconds));
}

export interface TotpVerifyResult {
  valid: boolean;
  /** Step that matched, so the caller can refuse a replay of the same window. */
  counter?: number;
}

/**
 * Verifies a code, allowing `window` steps of clock drift.
 * `lastAcceptedCounter` rejects a code that was already used in its own step.
 */
export function verifyTotpCode(
  secret: string,
  code: string,
  options: { nowMs: number; window?: number; stepSeconds?: number; lastAcceptedCounter?: number | null } = {
    nowMs: Date.now(),
  }
): TotpVerifyResult {
  const digitsOnly = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6,8}$/.test(digitsOnly)) return { valid: false };

  const step = options.stepSeconds ?? TOTP_STEP_SECONDS;
  const window = options.window ?? TOTP_WINDOW;
  const current = totpCounter(options.nowMs, step);

  let key: Uint8Array;
  try {
    key = base32Decode(secret);
  } catch {
    return { valid: false };
  }
  if (key.length === 0) return { valid: false };

  for (let offset = -window; offset <= window; offset += 1) {
    const counter = current + offset;
    if (counter < 0) continue;
    const expected = hotp(key, counter, digitsOnly.length);
    if (timingSafeEqualStrings(expected, digitsOnly)) {
      if (typeof options.lastAcceptedCounter === 'number' && counter <= options.lastAcceptedCounter) {
        return { valid: false };
      }
      return { valid: true, counter };
    }
  }
  return { valid: false };
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/** otpauth:// URL that any authenticator app can scan or import. */
export function buildOtpAuthUrl(input: {
  secret: string;
  account: string;
  issuer?: string;
  digits?: number;
  stepSeconds?: number;
}): string {
  const issuer = input.issuer ?? 'Treeline Tracker';
  const label = encodeURIComponent(`${issuer}:${input.account}`);
  const params = new URLSearchParams({
    secret: input.secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(input.digits ?? TOTP_DIGITS),
    period: String(input.stepSeconds ?? TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** Human-friendly one-time recovery codes: `abcd-efgh` style, no ambiguous characters. */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = crypto.randomBytes(8);
    let code = '';
    for (const byte of bytes) code += alphabet[byte % alphabet.length];
    codes.push(`${code.slice(0, 4)}-${code.slice(4, 8)}`);
  }
  return codes;
}

/** Only hashes are stored: a database leak must not hand out second factors. */
export function hashRecoveryCode(code: string): string {
  const normalized = normalizeRecoveryCode(code);
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function normalizeRecoveryCode(code: string): string {
  return String(code ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]/g, '');
}

/** Returns the index of the matching unused code, or `-1`. Constant-time per comparison. */
export function findRecoveryCodeIndex(hashes: readonly string[], candidate: string): number {
  const candidateHash = Buffer.from(hashRecoveryCode(candidate), 'utf8');
  let match = -1;
  for (let i = 0; i < hashes.length; i += 1) {
    const stored = Buffer.from(hashes[i], 'utf8');
    if (stored.length === candidateHash.length && crypto.timingSafeEqual(stored, candidateHash)) {
      match = i;
    }
  }
  return match;
}
