/**
 * @fileoverview Password Hashing Service (Argon2id primary, scrypt fallback)
 * Conforms to OWASP Password Storage Cheat Sheet:
 * - Argon2id (m=64 MiB, t=3, p=1) when the optional native module is available
 * - scrypt (N=2^16, r=8, p=1) as a compilation-free fallback
 * Never throws on verification failure: malformed or truncated hashes return `false`.
 */

import crypto from 'node:crypto';

export type PasswordAlgorithm = 'argon2id' | 'scrypt';

export interface PasswordHasher {
  readonly algorithm: PasswordAlgorithm;
  hash(password: string): Promise<string>;
  verify(password: string, encodedHash: string): Promise<boolean>;
  needsRehash(encodedHash: string): boolean;
}

interface Argon2Module {
  readonly argon2id: number;
  hash(password: string, options?: Record<string, unknown>): Promise<string>;
  verify(encodedHash: string, password: string): Promise<boolean>;
  needsRehash(encodedHash: string, options?: Record<string, unknown>): boolean;
}

const ARGON2_OPTIONS = {
  memoryCost: 65536, // 64 MiB
  timeCost: 3,
  parallelism: 1,
  hashLength: 32,
} as const;

const SCRYPT_PARAMS = {
  N: 65536,
  r: 8,
  p: 1,
  keyLength: 64,
  saltBytes: 16,
  maxMemory: 192 * 1024 * 1024,
} as const;

let argon2Loader: Promise<Argon2Module | null> | null = null;

/**
 * Loads the optional `argon2` native module exactly once.
 * A missing or non-compiling binary must never break authentication availability.
 */
function loadArgon2(): Promise<Argon2Module | null> {
  if (!argon2Loader) {
    argon2Loader = import('argon2')
      .then((loaded) => {
        const mod = (loaded as unknown as { default?: Argon2Module }).default ?? (loaded as unknown as Argon2Module);
        return typeof mod?.hash === 'function' && typeof mod?.verify === 'function' ? mod : null;
      })
      .catch(() => null);
  }
  return argon2Loader;
}

function scryptDerive(password: string, saltHex: string, keyLength: number, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password.normalize('NFKC'),
      saltHex,
      keyLength,
      { N, r, p, maxmem: SCRYPT_PARAMS.maxMemory },
      (error, derivedKey) => (error ? reject(error) : resolve(derivedKey))
    );
  });
}

async function scryptHash(password: string): Promise<string> {
  const salt = crypto.randomBytes(SCRYPT_PARAMS.saltBytes).toString('hex');
  const derived = await scryptDerive(password, salt, SCRYPT_PARAMS.keyLength, SCRYPT_PARAMS.N, SCRYPT_PARAMS.r, SCRYPT_PARAMS.p);
  const ln = Math.log2(SCRYPT_PARAMS.N);
  return `$scrypt$ln=${ln},r=${SCRYPT_PARAMS.r},p=${SCRYPT_PARAMS.p}$${salt}$${derived.toString('hex')}`;
}

async function scryptVerify(password: string, encodedHash: string): Promise<boolean> {
  const parts = encodedHash.split('$');
  // Format: ["", "scrypt", "ln=16,r=8,p=1", "<saltHex>", "<derivedHex>"]
  if (parts.length !== 5 || parts[1] !== 'scrypt') return false;

  const params = new Map<string, number>();
  for (const pair of parts[2].split(',')) {
    const [key, value] = pair.split('=');
    const parsed = Number.parseInt(value ?? '', 10);
    if (key && Number.isFinite(parsed)) params.set(key, parsed);
  }

  const ln = params.get('ln');
  const r = params.get('r');
  const p = params.get('p');
  if (ln === undefined || r === undefined || p === undefined || ln < 10 || ln > 20) return false;

  const salt = parts[3];
  const expected = Buffer.from(parts[4], 'hex');
  if (salt.length === 0 || expected.length === 0) return false;

  try {
    const derived = await scryptDerive(password, salt, expected.length, 2 ** ln, r, p);
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

class Argon2idScryptHasher implements PasswordHasher {
  get algorithm(): PasswordAlgorithm {
    return this.algorithmName;
  }

  private algorithmName: PasswordAlgorithm = 'scrypt';

  /** Resolves the active algorithm; called by the facade before reporting `algorithm`. */
  async prepare(): Promise<PasswordAlgorithm> {
    const argon2 = await loadArgon2();
    this.algorithmName = argon2 ? 'argon2id' : 'scrypt';
    return this.algorithmName;
  }

  async hash(password: string): Promise<string> {
    const argon2 = await loadArgon2();
    this.algorithmName = argon2 ? 'argon2id' : 'scrypt';
    if (argon2) {
      return argon2.hash(password.normalize('NFKC'), {
        type: argon2.argon2id,
        ...ARGON2_OPTIONS,
      });
    }
    return scryptHash(password);
  }

  async verify(password: string, encodedHash: string): Promise<boolean> {
    if (typeof encodedHash !== 'string' || encodedHash.length === 0) return false;

    if (encodedHash.startsWith('$argon2')) {
      const argon2 = await loadArgon2();
      if (!argon2) return false;
      try {
        return await argon2.verify(encodedHash, password.normalize('NFKC'));
      } catch {
        return false;
      }
    }

    if (encodedHash.startsWith('$scrypt$')) {
      return scryptVerify(password, encodedHash);
    }

    return false;
  }

  needsRehash(encodedHash: string): boolean {
    if (encodedHash.startsWith('$scrypt$')) return this.algorithmName === 'argon2id';
    if (!encodedHash.startsWith('$argon2id$')) return true;
    return (
      !encodedHash.includes(`m=${ARGON2_OPTIONS.memoryCost}`) ||
      !encodedHash.includes(`t=${ARGON2_OPTIONS.timeCost}`)
    );
  }
}

export const passwordHasher: PasswordHasher = new Argon2idScryptHasher();

/**
 * Verifies a password against a decoy hash so that unknown e-mail addresses and
 * wrong passwords take comparable time (anti user-enumeration timing oracle).
 */
export async function verifyAgainstDecoyHash(password: string): Promise<false> {
  const decoy =
    '$scrypt$ln=16,r=8,p=1$00000000000000000000000000000000$' +
    '0'.repeat(128);
  await passwordHasher.verify(password, decoy);
  return false;
}
