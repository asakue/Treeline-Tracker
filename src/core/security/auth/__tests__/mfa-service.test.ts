import { describe, expect, it } from 'vitest';
import { InMemoryAuthStore } from '../auth-store';
import { createAuthService, AuthError, type AuthService } from '../auth-service';
import { passwordHasher } from '../password';
import { totpCode } from '../totp';

const SECRET = new TextEncoder().encode('test-secret-at-least-32-characters-long!!');
const PASSWORD = 'Trecking-2026!';

async function build(): Promise<{ service: AuthService; userId: string; email: string }> {
  const store = new InMemoryAuthStore();
  // Real clock, so issued access tokens are valid against the JWT verifier as well.
  let clock = Date.now();
  const service = createAuthService({
    store,
    passwordHasher,
    signingKeys: { current: SECRET },
    now: () => clock,
    allowSelfRoleSelection: true,
  });

  const session = await service.register({
    email: 'rescuer@treeline.app',
    password: PASSWORD,
    displayName: 'Спасатель',
    role: 'hiker',
  });

  return {
    service: {
      ...service,
      // Test helper: move the injected clock forward when a scenario needs it.
      __advance: (ms: number) => {
        clock += ms;
      },
    } as AuthService & { __advance: (ms: number) => void },
    userId: session.user.id,
    email: 'rescuer@treeline.app',
  };
}

type TestService = AuthService & { __advance: (ms: number) => void };

/** Code for the step  away from now, using the same clock the service uses. */
function codeAt(secret: string, offsetMs = 0): string {
  return totpCode(secret, Date.now() + offsetMs);
}

describe('second factor (TOTP) — server-side', () => {
  it('enrolls, confirms and verifies with a real generated code', async () => {
    const { service, userId } = await build();

    const enrollment = await service.beginMfaEnrollment({ userId, currentPassword: PASSWORD });
    expect(enrollment.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(enrollment.otpauthUrl).toContain('otpauth://totp/');
    expect(await service.hasMfaEnabled(userId)).toBe(false);

    const confirmed = await service.confirmMfaEnrollment({
      userId,
      code: codeAt(enrollment.secret),
    });
    expect(confirmed.recoveryCodes).toHaveLength(8);
    expect(await service.hasMfaEnabled(userId)).toBe(true);

    // Enrollment itself already confirms this session.
    const sessionUser = await service.resolveAccessToken(
      (await service.login({ email: 'rescuer@treeline.app', password: PASSWORD }))!.accessToken
    );
    expect(sessionUser?.mfaEnabled).toBe(true);
    // …but a fresh login must ask again.
    expect(sessionUser?.isMfaVerified).toBe(false);

    (service as TestService).__advance(30_000);
    const verified = await service.verifyMfa({ userId, code: codeAt(enrollment.secret, 30_000) });
    expect(verified.verified).toBe(true);
    expect(verified.usedRecoveryCode).toBe(false);
    expect(verified.verifiedUntil).toBeGreaterThan(Date.now() - 1);

    const afterVerify = await service.resolveAccessToken(
      (await service.login({ email: 'rescuer@treeline.app', password: PASSWORD })).accessToken
    );
    expect(afterVerify?.isMfaVerified).toBe(false); // the new login reset it again
  });

  it('refuses enrollment without the current password', async () => {
    const { service, userId } = await build();
    await expect(
      service.beginMfaEnrollment({ userId, currentPassword: 'неверный пароль' })
    ).rejects.toBeInstanceOf(AuthError);
    expect(await service.hasMfaEnabled(userId)).toBe(false);
  });

  it('rejects a wrong confirmation code and keeps the factor off', async () => {
    const { service, userId } = await build();
    const enrollment = await service.beginMfaEnrollment({ userId, currentPassword: PASSWORD });

    await expect(service.confirmMfaEnrollment({ userId, code: '000000' })).rejects.toBeInstanceOf(AuthError);
    expect(await service.hasMfaEnabled(userId)).toBe(false);
    expect(enrollment.secret.length).toBeGreaterThan(0);
  });

  it('accepts a one-time recovery code and burns it', async () => {
    const { service, userId } = await build();
    const enrollment = await service.beginMfaEnrollment({ userId, currentPassword: PASSWORD });
    const { recoveryCodes = [] } = await service.confirmMfaEnrollment({
      userId,
      code: codeAt(enrollment.secret),
    });

    const first = await service.verifyMfa({ userId, code: recoveryCodes[0] });
    expect(first.usedRecoveryCode).toBe(true);

    // The same code must not work twice.
    await expect(service.verifyMfa({ userId, code: recoveryCodes[0] })).rejects.toBeInstanceOf(AuthError);
    // A different unused code still works.
    await expect(service.verifyMfa({ userId, code: recoveryCodes[1] })).resolves.toMatchObject({
      usedRecoveryCode: true,
    });
  });

  it('rejects a replayed TOTP code from an already accepted step', async () => {
    const { service, userId } = await build();
    const enrollment = await service.beginMfaEnrollment({ userId, currentPassword: PASSWORD });
    await service.confirmMfaEnrollment({ userId, code: codeAt(enrollment.secret) });

    // The confirmation already burned the current step, so the next step is the first valid one.
    (service as TestService).__advance(30_000);
    const nextCode = codeAt(enrollment.secret, 30_000);
    await expect(service.verifyMfa({ userId, code: nextCode })).resolves.toMatchObject({ verified: true });
    // Replaying the same code inside its window must fail.
    await expect(service.verifyMfa({ userId, code: nextCode })).rejects.toBeInstanceOf(AuthError);
  });

  it('accepts the next step after the window moves on', async () => {
    const { service, userId } = await build();
    const enrollment = await service.beginMfaEnrollment({ userId, currentPassword: PASSWORD });
    await service.confirmMfaEnrollment({ userId, code: codeAt(enrollment.secret) });

    (service as TestService).__advance(30_000);
    await expect(
      service.verifyMfa({ userId, code: codeAt(enrollment.secret, 30_000) })
    ).resolves.toMatchObject({ usedRecoveryCode: false });

    (service as TestService).__advance(30_000);
    await expect(
      service.verifyMfa({ userId, code: codeAt(enrollment.secret, 60_000) })
    ).resolves.toMatchObject({ usedRecoveryCode: false });
  });

  it('requires a valid code to disable, then clears everything', async () => {
    const { service, userId } = await build();
    const enrollment = await service.beginMfaEnrollment({ userId, currentPassword: PASSWORD });
    await service.confirmMfaEnrollment({ userId, code: codeAt(enrollment.secret) });

    await expect(service.disableMfa({ userId, code: '111111' })).rejects.toBeInstanceOf(AuthError);
    expect(await service.hasMfaEnabled(userId)).toBe(true);

    (service as TestService).__advance(30_000);
    const user = await service.disableMfa({ userId, code: codeAt(enrollment.secret, 30_000) });
    expect(user.mfaEnabled).toBe(false);
    expect(user.isMfaVerified).toBe(false);
    expect(await service.hasMfaEnabled(userId)).toBe(false);
  });

  it('refuses to enroll a guest account', async () => {
    const store = new InMemoryAuthStore();
    const service = createAuthService({
      store,
      passwordHasher,
      signingKeys: { current: SECRET },
      allowSelfRoleSelection: true,
    });
    const guest = await service.createGuestSession();
    await expect(
      service.beginMfaEnrollment({ userId: guest.user.id, currentPassword: 'x' })
    ).rejects.toBeInstanceOf(AuthError);
  });

  it('does not verify for an account that never enrolled', async () => {
    const { service, userId } = await build();
    await expect(service.verifyMfa({ userId, code: '123456' })).rejects.toThrow(/не включён/i);
  });
});
