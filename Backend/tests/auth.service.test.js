import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../src/lib/errors.js';
import {
  AUTH_AUDIT_ACTIONS,
  createAuthService,
} from '../src/modules/auth/auth.service.js';

const NOW = new Date('2026-12-10T10:00:00.000Z');
const SECRET = 's'.repeat(32);
const USER_ID = '11111111-1111-4111-8111-111111111111';
const CLIENT = { transactionClient: true };

const USER = {
  id: USER_ID,
  name: 'Test User',
  email: 'user@example.com',
  passwordHash: 'stored-hash',
  role: 'manager',
  isActive: true,
  mustChangePassword: false,
  tokenVersion: 2,
};

const PUBLIC_USER = {
  id: USER_ID,
  name: 'Test User',
  email: 'user@example.com',
  role: 'manager',
  isActive: true,
  mustChangePassword: false,
};

function makeRepository(overrides = {}) {
  return {
    withTransaction: vi.fn(async (fn) => fn(CLIENT)),
    findUserByEmail: vi.fn().mockResolvedValue(USER),
    findUserById: vi.fn().mockResolvedValue(USER),
    findUserForUpdate: vi.fn().mockResolvedValue(USER),
    findUserWithVenues: vi.fn().mockResolvedValue({ ...USER, venues: [] }),
    updateLastLogin: vi.fn().mockResolvedValue(true),
    insertRefreshToken: vi.fn().mockResolvedValue('new-refresh-id'),
    findRefreshTokenForUpdate: vi.fn().mockResolvedValue(null),
    markRefreshTokenReplaced: vi.fn().mockResolvedValue(true),
    revokeRefreshToken: vi.fn().mockResolvedValue(true),
    revokeFamily: vi.fn().mockResolvedValue([]),
    revokeAllUserRefreshTokens: vi.fn().mockResolvedValue([]),
    bumpTokenVersion: vi.fn().mockResolvedValue(USER.tokenVersion + 1),
    updatePassword: vi.fn().mockResolvedValue(true),
    insertAuditLog: vi.fn().mockResolvedValue('1'),
    ...overrides,
  };
}

function makePassword(overrides = {}) {
  return {
    verifyPassword: vi.fn().mockResolvedValue(true),
    verifyDummyPassword: vi.fn().mockResolvedValue(false),
    checkPasswordPolicy: vi.fn().mockReturnValue({ ok: true, reasons: [] }),
    hashPassword: vi.fn().mockResolvedValue('new-hash'),
    ...overrides,
  };
}

function makeTokens(overrides = {}) {
  return {
    REFRESH_TOKEN_TTL_MS: 7 * 24 * 60 * 60 * 1000,
    generateRefreshToken: vi.fn().mockReturnValue('new-raw-token'),
    hashRefreshToken: vi.fn((token) => `hash:${token}`),
    createAccessToken: vi.fn().mockReturnValue('access-token'),
    ...overrides,
  };
}

function makeRateLimiter(overrides = {}) {
  return {
    check: vi.fn().mockResolvedValue(undefined),
    recordFailure: vi.fn().mockResolvedValue(undefined),
    reset: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makeService(overrides = {}) {
  const repository = overrides.repository ?? makeRepository();
  const password = overrides.password ?? makePassword();
  const tokens = overrides.tokens ?? makeTokens();
  const rateLimiter = overrides.rateLimiter ?? makeRateLimiter();

  const service = createAuthService({
    config: { JWT_SECRET: SECRET, NODE_ENV: 'test' },
    logger: {},
    repository,
    rateLimiter,
    password,
    tokens,
    now: () => NOW,
  });

  return { service, repository, password, tokens, rateLimiter };
}

function storedRefreshToken(overrides = {}) {
  return {
    id: 'old-refresh-id',
    userId: USER_ID,
    tokenHash: 'hash:old-raw-token',
    familyId: 'family-1',
    expiresAt: new Date(NOW.getTime() + 60_000),
    revokedAt: null,
    replacedBy: null,
    ip: null,
    userAgent: null,
    createdAt: NOW,
    ...overrides,
  };
}

describe('auth service login', () => {
  it('normalizes the email, rotates a session, audits success, and returns safe data', async () => {
    const { service, repository, password, tokens, rateLimiter } = makeService();

    const result = await service.login({
      email: ' User@Example.COM ',
      password: 'correct-password',
      ip: '203.0.113.10',
      userAgent: 'vitest',
    });

    expect(rateLimiter.check).toHaveBeenCalledWith({
      email: 'user@example.com',
      ip: '203.0.113.10',
    });
    expect(repository.findUserByEmail).toHaveBeenCalledWith('user@example.com');
    expect(password.verifyPassword).toHaveBeenCalledWith('stored-hash', 'correct-password');
    expect(rateLimiter.reset).toHaveBeenCalledWith({
      email: 'user@example.com',
      ip: '203.0.113.10',
    });
    expect(repository.withTransaction).toHaveBeenCalledTimes(1);
    expect(repository.updateLastLogin).toHaveBeenCalledWith(USER_ID, NOW, CLIENT);

    const [insertedToken, tokenClient] = repository.insertRefreshToken.mock.calls[0];
    expect(tokenClient).toBe(CLIENT);
    expect(insertedToken).toMatchObject({
      userId: USER_ID,
      tokenHash: 'hash:new-raw-token',
      familyId: expect.any(String),
      expiresAt: new Date(NOW.getTime() + tokens.REFRESH_TOKEN_TTL_MS),
      ip: '203.0.113.10',
      userAgent: 'vitest',
    });

    const [audit, auditClient] = repository.insertAuditLog.mock.calls[0];
    expect(auditClient).toBe(CLIENT);
    expect(audit).toMatchObject({
      actorId: USER_ID,
      action: AUTH_AUDIT_ACTIONS.LOGIN_SUCCEEDED,
      entityType: 'user',
      entityId: USER_ID,
      details: { userAgent: 'vitest' },
      ip: '203.0.113.10',
    });
    expect(JSON.stringify(audit)).not.toContain('correct-password');
    expect(JSON.stringify(audit)).not.toContain('new-raw-token');

    expect(tokens.createAccessToken).toHaveBeenCalledWith(
      { userId: USER_ID, role: 'manager', tokenVersion: 2 },
      SECRET,
    );
    expect(result).toEqual({
      accessToken: 'access-token',
      refreshToken: 'new-raw-token',
      user: PUBLIC_USER,
    });
    expect(result.user).not.toHaveProperty('passwordHash');
  });

  it('runs a dummy verification and audits an unknown email without storing the email', async () => {
    const { service, repository, password, rateLimiter } = makeService({
      repository: makeRepository({
        findUserByEmail: vi.fn().mockResolvedValue(null),
      }),
    });

    await expect(
      service.login({
        email: 'missing@example.com',
        password: 'wrong-password',
        ip: '203.0.113.10',
        userAgent: 'vitest',
      }),
    ).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password.',
    });

    expect(password.verifyDummyPassword).toHaveBeenCalledWith('wrong-password');
    expect(password.verifyPassword).not.toHaveBeenCalled();
    expect(rateLimiter.recordFailure).toHaveBeenCalledWith({
      email: 'missing@example.com',
      ip: '203.0.113.10',
    });
    expect(rateLimiter.reset).not.toHaveBeenCalled();
    expect(repository.withTransaction).not.toHaveBeenCalled();

    const [audit] = repository.insertAuditLog.mock.calls[0];
    expect(audit).toMatchObject({
      actorId: null,
      action: AUTH_AUDIT_ACTIONS.LOGIN_FAILED,
      entityType: null,
      entityId: null,
      details: { reason: 'unknown_email', userAgent: 'vitest' },
      ip: '203.0.113.10',
    });
    expect(JSON.stringify(audit)).not.toContain('missing@example.com');
    expect(JSON.stringify(audit)).not.toContain('wrong-password');
  });

  it('audits a wrong password against the known user', async () => {
    const { service, repository, rateLimiter } = makeService({
      password: makePassword({
        verifyPassword: vi.fn().mockResolvedValue(false),
      }),
    });

    await expect(
      service.login({
        email: 'user@example.com',
        password: 'wrong-password',
        ip: '203.0.113.10',
      }),
    ).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });

    expect(rateLimiter.recordFailure).toHaveBeenCalled();
    expect(repository.withTransaction).not.toHaveBeenCalled();
    expect(repository.insertAuditLog.mock.calls[0][0]).toMatchObject({
      actorId: USER_ID,
      action: AUTH_AUDIT_ACTIONS.LOGIN_FAILED,
      details: { reason: 'invalid_password' },
    });
    expect(JSON.stringify(repository.insertAuditLog.mock.calls[0][0])).not.toContain(
      'wrong-password',
    );
  });

  it('returns the same error and audits an inactive account', async () => {
    const inactive = { ...USER, isActive: false };
    const { service, repository, rateLimiter } = makeService({
      repository: makeRepository({
        findUserByEmail: vi.fn().mockResolvedValue(inactive),
      }),
    });

    await expect(
      service.login({
        email: 'user@example.com',
        password: 'correct-password',
        ip: '203.0.113.10',
      }),
    ).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password.',
    });

    expect(rateLimiter.recordFailure).toHaveBeenCalled();
    expect(repository.insertAuditLog.mock.calls[0][0]).toMatchObject({
      actorId: USER_ID,
      details: { reason: 'inactive_account' },
    });
  });

  it('stops before loading a user when the rate limiter rejects', async () => {
    const blocked = new AppError(
      429,
      'RATE_LIMITED',
      'Too many login attempts. Try again later.',
    );
    const { service, repository, rateLimiter } = makeService({
      rateLimiter: makeRateLimiter({
        check: vi.fn().mockRejectedValue(blocked),
      }),
    });

    await expect(
      service.login({
        email: 'user@example.com',
        password: 'correct-password',
        ip: '203.0.113.10',
      }),
    ).rejects.toBe(blocked);

    expect(repository.findUserByEmail).not.toHaveBeenCalled();
    expect(repository.insertAuditLog).not.toHaveBeenCalled();
    expect(rateLimiter.recordFailure).not.toHaveBeenCalled();
  });

  it('fails closed without creating a session when the reset fails', async () => {
    const failure = new AppError(
      503,
      'LOGIN_UNAVAILABLE',
      'Login is temporarily unavailable.',
    );
    const { service, repository, rateLimiter } = makeService({
      rateLimiter: makeRateLimiter({
        reset: vi.fn().mockRejectedValue(failure),
      }),
    });

    await expect(
      service.login({
        email: 'user@example.com',
        password: 'correct-password',
        ip: '203.0.113.10',
      }),
    ).rejects.toBe(failure);

    expect(rateLimiter.check).toHaveBeenCalled();
    expect(repository.withTransaction).not.toHaveBeenCalled();
    expect(repository.insertAuditLog).not.toHaveBeenCalled();
  });
});

describe('auth service refresh', () => {
  it('rotates the token inside the same family', async () => {
    const repository = makeRepository({
      findRefreshTokenForUpdate: vi.fn().mockResolvedValue(storedRefreshToken()),
      insertRefreshToken: vi.fn().mockResolvedValue('new-refresh-id'),
    });
    const { service, tokens } = makeService({ repository });

    const result = await service.refresh({
      refreshToken: 'old-raw-token',
      ip: '203.0.113.10',
      userAgent: 'vitest',
    });

    expect(repository.findRefreshTokenForUpdate).toHaveBeenCalledWith(
      'hash:old-raw-token',
      CLIENT,
    );
    expect(repository.findUserForUpdate).toHaveBeenCalledWith(USER_ID, CLIENT);

    const [inserted, tokenClient] = repository.insertRefreshToken.mock.calls[0];
    expect(tokenClient).toBe(CLIENT);
    expect(inserted).toMatchObject({
      userId: USER_ID,
      tokenHash: 'hash:new-raw-token',
      familyId: 'family-1',
      ip: '203.0.113.10',
      userAgent: 'vitest',
    });
    expect(repository.markRefreshTokenReplaced).toHaveBeenCalledWith(
      'old-refresh-id',
      'new-refresh-id',
      NOW,
      CLIENT,
    );
    expect(repository.bumpTokenVersion).not.toHaveBeenCalled();
    expect(tokens.createAccessToken).toHaveBeenCalledWith(
      { userId: USER_ID, role: 'manager', tokenVersion: 2 },
      SECRET,
    );
    expect(result).toEqual({
      accessToken: 'access-token',
      refreshToken: 'new-raw-token',
      user: PUBLIC_USER,
    });
  });

  it('rejects a missing or unknown refresh token', async () => {
    const missing = makeService();
    await expect(missing.service.refresh({ refreshToken: '', ip: '203.0.113.10' })).rejects
      .toMatchObject({ status: 401, code: 'INVALID_REFRESH_TOKEN' });
    expect(missing.repository.withTransaction).not.toHaveBeenCalled();

    const unknown = makeService();
    await expect(
      unknown.service.refresh({ refreshToken: 'unknown', ip: '203.0.113.10' }),
    ).rejects.toMatchObject({ status: 401, code: 'INVALID_REFRESH_TOKEN' });
    expect(unknown.repository.withTransaction).toHaveBeenCalledTimes(1);
    expect(unknown.repository.insertRefreshToken).not.toHaveBeenCalled();
  });

  it('revokes the family and bumps the token version on reuse', async () => {
    const revokedAt = new Date(NOW.getTime() - 1_000);
    const repository = makeRepository({
      findRefreshTokenForUpdate: vi
        .fn()
        .mockResolvedValue(storedRefreshToken({ revokedAt, replacedBy: 'newer-id' })),
      revokeFamily: vi.fn().mockResolvedValue(['active-id']),
    });
    const { service } = makeService({ repository });

    await expect(
      service.refresh({ refreshToken: 'old-raw-token', ip: '203.0.113.10' }),
    ).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_REFRESH_TOKEN',
      message: 'Invalid or expired session.',
    });

    expect(repository.revokeFamily).toHaveBeenCalledWith('family-1', NOW, CLIENT);
    expect(repository.bumpTokenVersion).toHaveBeenCalledWith(USER_ID, CLIENT);
    expect(repository.insertRefreshToken).not.toHaveBeenCalled();
    expect(repository.insertAuditLog.mock.calls[0][0]).toMatchObject({
      actorId: USER_ID,
      action: AUTH_AUDIT_ACTIONS.REFRESH_REUSE_DETECTED,
      details: { reason: 'refresh_token_reuse' },
    });
  });

  it('does not bump the token version when no active family row existed', async () => {
    const repository = makeRepository({
      findRefreshTokenForUpdate: vi
        .fn()
        .mockResolvedValue(storedRefreshToken({ revokedAt: NOW })),
      revokeFamily: vi.fn().mockResolvedValue([]),
    });
    const { service } = makeService({ repository });

    await expect(
      service.refresh({ refreshToken: 'old-raw-token', ip: '203.0.113.10' }),
    ).rejects.toMatchObject({ status: 401, code: 'INVALID_REFRESH_TOKEN' });

    expect(repository.revokeFamily).toHaveBeenCalled();
    expect(repository.bumpTokenVersion).not.toHaveBeenCalled();
  });

  it('revokes an expired token without rotating it', async () => {
    const repository = makeRepository({
      findRefreshTokenForUpdate: vi.fn().mockResolvedValue(
        storedRefreshToken({ expiresAt: new Date(NOW.getTime() - 1) }),
      ),
    });
    const { service } = makeService({ repository });

    await expect(
      service.refresh({ refreshToken: 'old-raw-token', ip: '203.0.113.10' }),
    ).rejects.toMatchObject({ status: 401, code: 'INVALID_REFRESH_TOKEN' });

    expect(repository.revokeRefreshToken).toHaveBeenCalledWith(
      'old-refresh-id',
      NOW,
      CLIENT,
    );
    expect(repository.insertRefreshToken).not.toHaveBeenCalled();
    expect(repository.findUserForUpdate).not.toHaveBeenCalled();
  });

  it('revokes the family when the user is inactive', async () => {
    const repository = makeRepository({
      findRefreshTokenForUpdate: vi.fn().mockResolvedValue(storedRefreshToken()),
      findUserForUpdate: vi.fn().mockResolvedValue({ ...USER, isActive: false }),
    });
    const { service } = makeService({ repository });

    await expect(
      service.refresh({ refreshToken: 'old-raw-token', ip: '203.0.113.10' }),
    ).rejects.toMatchObject({ status: 401, code: 'INVALID_REFRESH_TOKEN' });

    expect(repository.revokeFamily).toHaveBeenCalledWith('family-1', NOW, CLIENT);
    expect(repository.bumpTokenVersion).not.toHaveBeenCalled();
    expect(repository.insertRefreshToken).not.toHaveBeenCalled();
  });
});

describe('auth service logout', () => {
  it('does nothing when the refresh cookie is absent', async () => {
    const { service, repository } = makeService();

    await service.logout({ refreshToken: undefined, ip: '203.0.113.10' });

    expect(repository.withTransaction).not.toHaveBeenCalled();
  });

  it('revokes only the current refresh token and audits the logout', async () => {
    const repository = makeRepository({
      findRefreshTokenForUpdate: vi.fn().mockResolvedValue(storedRefreshToken()),
    });
    const { service } = makeService({ repository });

    await service.logout({
      refreshToken: 'old-raw-token',
      ip: '203.0.113.10',
      userAgent: 'vitest',
    });

    expect(repository.findRefreshTokenForUpdate).toHaveBeenCalledWith(
      'hash:old-raw-token',
      CLIENT,
    );
    expect(repository.revokeRefreshToken).toHaveBeenCalledWith(
      'old-refresh-id',
      NOW,
      CLIENT,
    );
    expect(repository.revokeFamily).not.toHaveBeenCalled();
    expect(repository.insertAuditLog.mock.calls[0][0]).toMatchObject({
      actorId: USER_ID,
      action: AUTH_AUDIT_ACTIONS.LOGOUT,
      ip: '203.0.113.10',
    });
  });

  it('is idempotent for an unknown refresh token', async () => {
    const { service, repository } = makeService();

    await service.logout({ refreshToken: 'unknown', ip: '203.0.113.10' });

    expect(repository.findRefreshTokenForUpdate).toHaveBeenCalled();
    expect(repository.revokeRefreshToken).not.toHaveBeenCalled();
    expect(repository.insertAuditLog).not.toHaveBeenCalled();
  });
});

describe('auth service me', () => {
  it('returns the fresh user and allowed venues without the password hash', async () => {
    const venue = {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Stadium Alpha',
      address: '1 Alpha Way',
      timezone: 'UTC',
      isActive: true,
    };
    const { service } = makeService({
      repository: makeRepository({
        findUserWithVenues: vi.fn().mockResolvedValue({ ...USER, venues: [venue] }),
      }),
    });

    const result = await service.me({ userId: USER_ID });

    expect(result).toEqual({ ...PUBLIC_USER, venues: [venue] });
    expect(result).not.toHaveProperty('passwordHash');
  });

  it('rejects missing and inactive users', async () => {
    for (const user of [null, { ...USER, isActive: false }]) {
      const { service } = makeService({
        repository: makeRepository({
          findUserWithVenues: vi.fn().mockResolvedValue(user),
        }),
      });

      await expect(service.me({ userId: USER_ID })).rejects.toMatchObject({
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Authentication required.',
      });
    }
  });
});

describe('auth service changePassword', () => {
  it('verifies the current password, updates the hash, revokes sessions, and audits', async () => {
    const { service, repository, password } = makeService();

    await service.changePassword({
      userId: USER_ID,
      currentPassword: 'current-password',
      newPassword: 'new-password',
      ip: '203.0.113.10',
      userAgent: 'vitest',
    });

    expect(repository.findUserForUpdate).toHaveBeenCalledWith(USER_ID, CLIENT);
    expect(password.verifyPassword).toHaveBeenCalledWith('stored-hash', 'current-password');
    expect(password.checkPasswordPolicy).toHaveBeenCalledWith(
      'new-password',
      'user@example.com',
    );
    expect(password.hashPassword).toHaveBeenCalledWith('new-password');
    expect(repository.updatePassword).toHaveBeenCalledWith(
      USER_ID,
      'new-hash',
      CLIENT,
    );
    expect(repository.bumpTokenVersion).toHaveBeenCalledWith(USER_ID, CLIENT);
    expect(repository.revokeAllUserRefreshTokens).toHaveBeenCalledWith(
      USER_ID,
      NOW,
      CLIENT,
    );

    const [audit] = repository.insertAuditLog.mock.calls[0];
    expect(audit).toMatchObject({
      actorId: USER_ID,
      action: AUTH_AUDIT_ACTIONS.PASSWORD_CHANGED,
      entityType: 'user',
      entityId: USER_ID,
      ip: '203.0.113.10',
    });
    expect(JSON.stringify(audit)).not.toContain('new-password');
    expect(JSON.stringify(audit)).not.toContain('new-hash');
  });

  it('rejects a wrong current password without updating anything', async () => {
    const { service, repository, password } = makeService({
      password: makePassword({
        verifyPassword: vi.fn().mockResolvedValue(false),
      }),
    });

    await expect(
      service.changePassword({
        userId: USER_ID,
        currentPassword: 'wrong',
        newPassword: 'new-password',
        ip: '203.0.113.10',
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_CURRENT_PASSWORD',
      message: 'Current password is incorrect.',
    });

    expect(password.checkPasswordPolicy).not.toHaveBeenCalled();
    expect(password.hashPassword).not.toHaveBeenCalled();
    expect(repository.updatePassword).not.toHaveBeenCalled();
    expect(repository.bumpTokenVersion).not.toHaveBeenCalled();
    expect(repository.revokeAllUserRefreshTokens).not.toHaveBeenCalled();
    expect(repository.insertAuditLog.mock.calls[0][0]).toMatchObject({
      action: AUTH_AUDIT_ACTIONS.PASSWORD_CHANGE_FAILED,
      details: { reason: 'invalid_current_password' },
    });
    expect(JSON.stringify(repository.insertAuditLog.mock.calls[0][0])).not.toContain(
      'new-password',
    );
  });

  it('returns policy reasons and audits without hashing an invalid new password', async () => {
    const reasons = ['too_short', 'too_common'];
    const { service, repository, password } = makeService({
      password: makePassword({
        checkPasswordPolicy: vi.fn().mockReturnValue({ ok: false, reasons }),
      }),
    });

    await expect(
      service.changePassword({
        userId: USER_ID,
        currentPassword: 'current-password',
        newPassword: 'short',
        ip: '203.0.113.10',
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'PASSWORD_POLICY',
      message: 'Password does not meet the requirements.',
      details: { reasons },
    });

    expect(password.hashPassword).not.toHaveBeenCalled();
    expect(repository.updatePassword).not.toHaveBeenCalled();
    expect(repository.insertAuditLog.mock.calls[0][0]).toMatchObject({
      action: AUTH_AUDIT_ACTIONS.PASSWORD_CHANGE_FAILED,
      details: { reason: 'password_policy', reasons },
    });
  });

  it('rejects missing and inactive users without writes', async () => {
    for (const user of [null, { ...USER, isActive: false }]) {
      const { service, repository } = makeService({
        repository: makeRepository({
          findUserForUpdate: vi.fn().mockResolvedValue(user),
        }),
      });

      await expect(
        service.changePassword({
          userId: USER_ID,
          currentPassword: 'current-password',
          newPassword: 'new-password',
          ip: '203.0.113.10',
        }),
      ).rejects.toMatchObject({
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Authentication required.',
      });

      expect(repository.updatePassword).not.toHaveBeenCalled();
      expect(repository.bumpTokenVersion).not.toHaveBeenCalled();
      expect(repository.revokeAllUserRefreshTokens).not.toHaveBeenCalled();
      expect(repository.insertAuditLog).not.toHaveBeenCalled();
    }
  });
});
