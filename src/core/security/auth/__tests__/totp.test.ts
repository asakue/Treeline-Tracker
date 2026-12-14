import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import {
  base32Decode,
  base32Encode,
  buildOtpAuthUrl,
  findRecoveryCodeIndex,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  normalizeRecoveryCode,
  totpCode,
  verifyTotpCode,
} from '@/core/security/auth/totp';

const NOW = 1_766_000_000_000; // fixed clock: tests must not depend on when they run

describe('base32', () => {
  it('round-trips arbitrary bytes', () => {
    const bytes = crypto.randomBytes(20);
    expect(Array.from(base32Decode(base32Encode(bytes)))).toEqual(Array.from(bytes));
  });

  it('matches the RFC 4648 test vectors used by authenticator apps', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(Buffer.from(base32Decode('MZXW6YTBOI======')).toString()).toBe('foobar');
  });

  it('rejects characters outside the alphabet instead of silently guessing', () => {
    expect(() => base32Decode('MZXW6YT!O')).toThrow('INVALID_BASE32');
  });
});

describe('generateTotpSecret', () => {
  it('produces 160 bits of base32', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(secret)).toHaveLength(20);
  });

  it('never repeats itself', () => {
    const secrets = new Set(Array.from({ length: 20 }, () => generateTotpSecret()));
    expect(secrets.size).toBe(20);
  });
});

describe('totpCode / verifyTotpCode', () => {
  // RFC 6238 Appendix B (SHA1) with the 8-digit extension truncated to 6 digits.
  it('matches the RFC 6238 SHA1 vector', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(totpCode(secret, 59 * 1000)).toBe('287082');
    expect(totpCode(secret, 1111111109 * 1000)).toBe('081804');
  });

  it('accepts the current code, a code from the previous step and one from the next', () => {
    const secret = generateTotpSecret();
    const step = 30;
    const now = NOW;

    for (const drift of [-1, 0, 1]) {
      const code = totpCode(secret, now + drift * step * 1000);
      expect(verifyTotpCode(secret, code, { nowMs: now }).valid).toBe(true);
    }
  });

  it('rejects a code from far outside the window', () => {
    const secret = generateTotpSecret();
    const old = totpCode(secret, NOW - 5 * 30 * 1000);
    expect(verifyTotpCode(secret, old, { nowMs: NOW }).valid).toBe(false);
  });

  it('rejects malformed input without throwing', () => {
    const secret = generateTotpSecret();
    for (const bad of ['', '12345', 'abcdef', '1234567x', null as unknown as string]) {
      expect(verifyTotpCode(secret, bad, { nowMs: NOW }).valid).toBe(false);
    }
    expect(verifyTotpCode('NOT-BASE32!', '123456', { nowMs: NOW }).valid).toBe(false);
    expect(verifyTotpCode('', '123456', { nowMs: NOW }).valid).toBe(false);
  });

  it('tolerates the spaces people type when they copy a code', () => {
    const secret = generateTotpSecret();
    const code = totpCode(secret, NOW);
    expect(verifyTotpCode(secret, `${code.slice(0, 3)} ${code.slice(3)}`, { nowMs: NOW }).valid).toBe(true);
  });

  it('refuses a replay of the step that was already accepted', () => {
    const secret = generateTotpSecret();
    const code = totpCode(secret, NOW);
    const first = verifyTotpCode(secret, code, { nowMs: NOW });
    expect(first.valid).toBe(true);

    const replay = verifyTotpCode(secret, code, {
      nowMs: NOW,
      lastAcceptedCounter: first.counter ?? null,
    });
    expect(replay.valid).toBe(false);
  });

  it('reports which step matched so callers can store it', () => {
    const secret = generateTotpSecret();
    const result = verifyTotpCode(secret, totpCode(secret, NOW), { nowMs: NOW });
    expect(result.counter).toBe(Math.floor(NOW / 1000 / 30));
  });
});

describe('buildOtpAuthUrl', () => {
  it('builds a scannable otpauth URL with the issuer and account', () => {
    const url = buildOtpAuthUrl({ secret: 'JBSWY3DPEHPK3PXP', account: 'guide@treeline.app' });
    expect(url.startsWith('otpauth://totp/')).toBe(true);
    expect(url).toContain('Treeline%20Tracker%3Aguide%40treeline.app');
    expect(url).toContain('secret=JBSWY3DPEHPK3PXP');
    expect(url).toContain('period=30');
    expect(url).toContain('digits=6');
    expect(url).toContain('algorithm=SHA1');
  });
});

describe('recovery codes', () => {
  it('generates the requested number of unique, readable codes', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    for (const code of codes) expect(code).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}$/);
  });

  it('hashes case- and separator-insensitively', () => {
    const hash = hashRecoveryCode('abcd-efgh');
    expect(normalizeRecoveryCode(' ABCD EFGH ')).toBe('abcdefgh');
    expect(hashRecoveryCode('ABCD EFGH')).toBe(hash);
    expect(hashRecoveryCode('abcd-efgi')).not.toBe(hash);
  });

  it('finds the matching code and reports -1 for a wrong one', () => {
    const codes = generateRecoveryCodes(4);
    const hashes = codes.map(hashRecoveryCode);
    expect(findRecoveryCodeIndex(hashes, codes[2].toUpperCase())).toBe(2);
    expect(findRecoveryCodeIndex(hashes, 'zzzz-zzzz')).toBe(-1);
    expect(findRecoveryCodeIndex([], 'abcd-efgh')).toBe(-1);
  });
});
