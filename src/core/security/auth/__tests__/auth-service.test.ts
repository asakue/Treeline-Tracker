import { describe, it, expect, beforeEach } from 'vitest';
import { SignJWT } from 'jose';
import { InMemoryAuthStore } from '../auth-store';
import { createAuthService, AuthError, PASSWORD_MIN_LENGTH, type AuthService } from '../auth-service';
import { passwordHasher } from '../password';
import {
  ACCESS_TOKEN_ISSUER,
  ACCESS_TOKEN_AUDIENCE,
  hashRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from '../tokens';

const SECRET_TEXT = 'test-secret-at-least-32-characters-long!!';
const SECRET = new TextEncoder().encode(SECRET_TEXT);
/** jose accepts a realm-independent JWK for test-local signing. */
const SECRET_JWK = { kty: 'oct', k: Buffer.from(SECRET_TEXT).toString('base64url') };
const OTHER_SECRET = new TextEncoder().encode('different-secret-at-least-32-chars-long!');

function buildService(overrides: Partial<Parameters<typeof createAuthService>[0]> = {}): {
  service: AuthService;
  store: InMemoryAuthStore;
} {
  const store = new InMemoryAuthStore();
  const service = createAuthService({
    store,
    passwordHasher,
    signingKeys: { current: SECRET },
    allowSelfRoleSelection: true,
    ...overrides,
  });
  return { service, store };
}

async function expectAuthError(promise: Promise<unknown>, code: string, status?: number): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(AuthError);
  await promise.catch((error: AuthError) => {
    expect(error.code).toBe(code);
    if (status !== undefined) expect(error.status).toBe(status);
  });
}

describe('Auth service — account lifecycle', () => {
  let service: AuthService;
  let store: InMemoryAuthStore;

  beforeEach(() => {
    ({ service, store } = buildService());
  });

  it('makes the very first account an administrator and later ones ordinary members', async () => {
    const first = await service.register({ email: 'Chief@Treeline.app', password: 'strong-pass-1', role: 'guide' });
    expect(first.user.role).toBe('admin');
    expect(first.user.email).toBe('chief@treeline.app');

    const second = await service.register({ email: 'hiker@treeline.app', password: 'strong-pass-2', role: 'guide' });
    expect(second.user.role).toBe('guide');
  });

  it('rejects self-assigned privileged roles', async () => {
    await service.register({ email: 'first@treeline.app', password: 'strong-pass-1' });
    await expectAuthError(
      service.register({ email: 'bad@treeline.app', password: 'strong-pass-2', role: 'rescuer' }),
      'FORBIDDEN_ROLE',
      403
    );
    await expectAuthError(
      service.register({ email: 'bad2@treeline.app', password: 'strong-pass-2', role: 'admin' }),
      'FORBIDDEN_ROLE',
      403
    );
  });

  it('enforces password length and e-mail uniqueness', async () => {
    await expectAuthError(
      service.register({ email: 'short@treeline.app', password: 'x'.repeat(PASSWORD_MIN_LENGTH - 1) }),
      'VALIDATION_ERROR',
      400
    );
    await service.register({ email: 'dup@treeline.app', password: 'strong-pass-1' });
    await expectAuthError(
      service.register({ email: 'DUP@treeline.app', password: 'strong-pass-2' }),
      'EMAIL_TAKEN',
      409
    );
  });

  it('logs in with the correct password only and never leaks account existence', async () => {
    await service.register({ email: 'hiker@treeline.app', password: 'correct-horse' });

    const session = await service.login({ email: 'hiker@treeline.app', password: 'correct-horse' });
    expect(session.user.email).toBe('hiker@treeline.app');

    await expectAuthError(
      service.login({ email: 'hiker@treeline.app', password: 'wrong-password' }),
      'INVALID_CREDENTIALS',
      401
    );
    await expectAuthError(
      service.login({ email: 'nobody@treeline.app', password: 'wrong-password' }),
      'INVALID_CREDENTIALS',
      401
    );
  });

  it('locks an account after repeated failures and unlocks after the window', async () => {
    let now = 1_700_000_000_000;
    ({ service, store } = buildService({ now: () => now, maxFailedLogins: 3, lockoutMs: 60_000 }));
    await service.register({ email: 'target@treeline.app', password: 'correct-horse' });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expectAuthError(
        service.login({ email: 'target@treeline.app', password: `nope-${attempt}` }),
        'INVALID_CREDENTIALS'
      );
    }

    await expectAuthError(
      service.login({ email: 'target@treeline.app', password: 'correct-horse' }),
      'ACCOUNT_LOCKED',
      429
    );

    now += 61_000;
    const recovered = await service.login({ email: 'target@treeline.app', password: 'correct-horse' });
    expect(recovered.user.email).toBe('target@treeline.app');
  });

  it('never lets an anonymous guest authenticate by password', async () => {
    const guest = await service.createGuestSession({ displayName: 'Позывной-42' });
    expect(guest.user.isAnonymous).toBe(true);
    expect(guest.user.role).toBe('hiker');
    expect(guest.user.email).toBeNull();

    const guestRecord = await store.getUserById(guest.user.id);
    expect(guestRecord?.passwordHash).toBeNull();
  });

  it('caps guest role escalation at the non-privileged set', async () => {
    const guest = await service.createGuestSession({ displayName: 'Гость', role: 'admin' });
    expect(guest.user.role).toBe('hiker');
  });

  it('does not let an anonymous guest consume the bootstrap administrator slot', async () => {
    await service.createGuestSession({ displayName: 'Первый открывший приложение' });

    const admin = await service.register({ email: 'chief@treeline.app', password: 'strong-pass-1' });
    expect(admin.user.role).toBe('admin');
  });
});

describe('Auth service — refresh token rotation', () => {
  it('rotates refresh tokens and revokes the family when a spent token is replayed', async () => {
    const { service } = buildService({ allowSelfRoleSelection: true });
    const registered = await service.register({ email: 'rot@treeline.app', password: 'strong-pass-1' });

    const firstRefresh = registered.refreshToken;
    const second = await service.refresh(firstRefresh);
    expect(second.refreshToken).not.toBe(firstRefresh);

    // Replaying the already-rotated secret is treated as theft.
    await expectAuthError(service.refresh(firstRefresh), 'INVALID_REFRESH_TOKEN', 401);

    // …and the whole family, including the freshly issued token, is now dead.
    await expectAuthError(service.refresh(second.refreshToken), 'INVALID_REFRESH_TOKEN', 401);
  });

  it('rejects malformed and unknown refresh tokens without touching other sessions', async () => {
    const { service } = buildService();
    const a = await service.register({ email: 'a@treeline.app', password: 'strong-pass-1' });
    const b = await service.register({ email: 'b@treeline.app', password: 'strong-pass-1' });

    await expectAuthError(service.refresh('not-a-real-token'), 'INVALID_REFRESH_TOKEN', 401);
    await expectAuthError(service.refresh('A'.repeat(43)), 'INVALID_REFRESH_TOKEN', 401);

    // Session b is unaffected by the failed attempts above.
    const rotatedB = await service.refresh(b.refreshToken);
    expect(rotatedB.user.id).toBe(b.user.id);
    expect(a.user.id).not.toBe(b.user.id);
  });

  it('revokes every session of the account on logout(allDevices)', async () => {
    const { service } = buildService();
    const session = await service.register({ email: 'logout@treeline.app', password: 'strong-pass-1' });

    await service.logout(session.refreshToken, { allDevices: true, userId: session.user.id });
    await expectAuthError(service.refresh(session.refreshToken), 'INVALID_REFRESH_TOKEN', 401);
  });

  it('stores only the hash of the refresh secret', async () => {
    const { service, store } = buildService();
    const session = await service.register({ email: 'hash@treeline.app', password: 'strong-pass-1' });

    const stored = await store.findRefreshToken(hashRefreshToken(session.refreshToken));
    expect(stored).not.toBeNull();
    expect(stored?.tokenHash).not.toBe(session.refreshToken);
  });
});

describe('Auth service — access token verification', () => {
  it('resolves a user from a signed access token', async () => {
    const { service } = buildService();
    const session = await service.register({ email: 'resolve@treeline.app', password: 'strong-pass-1' });

    const resolved = await service.resolveAccessToken(session.accessToken);
    expect(resolved?.id).toBe(session.user.id);
    expect(resolved?.role).toBe(session.user.role);
  });

  it('rejects tokens signed with a foreign key or with tampered claims', async () => {
    const { service } = buildService();
    const session = await service.register({ email: 'forge@treeline.app', password: 'strong-pass-1' });

    const foreign = await signAccessToken(
      { uid: session.user.id, role: 'admin', displayName: 'Attacker' },
      OTHER_SECRET
    );
    expect(await service.resolveAccessToken(foreign.token)).toBeNull();

    const [, payload, signature] = session.accessToken.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')), role: 'admin' })
    ).toString('base64url');
    expect(await service.resolveAccessToken(`eyJhbGciOiJIUzI1NiJ9.${forgedPayload}.${signature}`)).toBeNull();
  });

  it('rejects an unsigned base64 JSON "token" (the previous bypass)', async () => {
    const { service } = buildService();
    const legacy = Buffer.from(JSON.stringify({ uid: 'attacker', role: 'admin' })).toString('base64');
    expect(await service.resolveAccessToken(legacy)).toBeNull();
  });

  it('rejects tokens with an unexpected issuer or audience', async () => {
    const { service } = buildService();
    const wrongIssuer = await new SignJWT({ role: 'admin' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('someone')
      .setIssuer('evil-issuer')
      .setAudience(ACCESS_TOKEN_AUDIENCE)
      .setJti('jti-1')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(SECRET_JWK);
    expect(await service.resolveAccessToken(wrongIssuer)).toBeNull();

    const wrongAudience = await new SignJWT({ role: 'admin' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('someone')
      .setIssuer(ACCESS_TOKEN_ISSUER)
      .setAudience('other-service')
      .setJti('jti-2')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(SECRET_JWK);
    expect(await service.resolveAccessToken(wrongAudience)).toBeNull();
  });

  it('drops access immediately once the account is deactivated', async () => {
    const { service, store } = buildService();
    const session = await service.register({ email: 'gone@treeline.app', password: 'strong-pass-1' });
    const record = await store.getUserById(session.user.id);
    expect(record).not.toBeNull();
    await store.saveUser({ ...record!, isActive: false });

    expect(await service.resolveAccessToken(session.accessToken)).toBeNull();
  });
});

describe('Auth service — password reset', () => {
  it('answers neutrally for unknown addresses and consumes reset tickets once', async () => {
    const delivered: Array<{ userId: string; token: string }> = [];
    const { service } = buildService({
      onPasswordResetToken: (user, token) => {
        delivered.push({ userId: user.id, token });
      },
    });

    await expect(service.requestPasswordReset('ghost@treeline.app')).resolves.toEqual({ requested: true });
    expect(delivered).toHaveLength(0);

    const session = await service.register({ email: 'reset@treeline.app', password: 'old-password' });
    await service.requestPasswordReset('reset@treeline.app');
    expect(delivered).toHaveLength(1);

    await expectAuthError(
      service.resetPassword({ token: 'x'.repeat(43), password: 'new-password' }),
      'INVALID_RESET_TOKEN',
      400
    );

    await service.resetPassword({ token: delivered[0].token, password: 'new-password' });
    await expectAuthError(
      service.resetPassword({ token: delivered[0].token, password: 'another-password' }),
      'INVALID_RESET_TOKEN',
      400
    );

    // The password changed, and the session that existed before the reset is gone.
    const relogin = await service.login({ email: 'reset@treeline.app', password: 'new-password' });
    expect(relogin.user.id).toBe(session.user.id);
    await expectAuthError(service.refresh(session.refreshToken), 'INVALID_REFRESH_TOKEN', 401);
  });
});

describe('Token primitives', () => {
  it('verifies only its own tokens against the rotated key ring', async () => {
    const signed = await signAccessToken({ uid: 'user-1', role: 'guide', displayName: 'Test' }, SECRET);

    expect(await verifyAccessToken(signed.token, [SECRET])).not.toBeNull();
    expect(await verifyAccessToken(signed.token, [OTHER_SECRET])).toBeNull();
    // A rotated key ring still accepts the previous secret during overlap.
    expect(await verifyAccessToken(signed.token, [OTHER_SECRET, SECRET])).not.toBeNull();
  });

  it('rejects expired tokens', async () => {
    const issuedAt = Math.floor(Date.now() / 1000) - 3600;
    const signed = await signAccessToken(
      { uid: 'user-1', role: 'hiker', displayName: 'Test' },
      SECRET,
      issuedAt
    );
    expect(await verifyAccessToken(signed.token, [SECRET], { clockToleranceSeconds: 0 })).toBeNull();
  });

  it('hashes passwords with a salt and verifies them', async () => {
    const first = await passwordHasher.hash('correct-horse');
    const second = await passwordHasher.hash('correct-horse');
    expect(first).not.toBe(second);
    expect(first.startsWith('$argon2id$') || first.startsWith('$scrypt$')).toBe(true);
    expect(await passwordHasher.verify('correct-horse', first)).toBe(true);
    expect(await passwordHasher.verify('wrong-horse', first)).toBe(false);
    expect(await passwordHasher.verify('correct-horse', 'garbage')).toBe(false);
  });
});
