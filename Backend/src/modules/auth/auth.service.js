import { randomUUID } from 'node:crypto';

import { AppError } from '../../lib/errors.js';

export const AUTH_AUDIT_ACTIONS = Object.freeze({
  LOGIN_SUCCEEDED: 'auth.login_succeeded',
  LOGIN_FAILED: 'auth.login_failed',
  REFRESH_REUSE_DETECTED: 'auth.refresh_reuse_detected',
  LOGOUT: 'auth.logout',
  PASSWORD_CHANGED: 'auth.password_changed',
  PASSWORD_CHANGE_FAILED: 'auth.password_change_failed',
});

function invalidCredentials() {
  return new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
}

function invalidRefreshToken() {
  return new AppError(401, 'INVALID_REFRESH_TOKEN', 'Invalid or expired session.');
}

function unauthenticated() {
  return new AppError(401, 'UNAUTHENTICATED', 'Authentication required.');
}

function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

function toPublicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    mustChangePassword: user.mustChangePassword,
  };
}

function auditDetails(reason, userAgent) {
  const details = {};
  if (reason) {
    details.reason = reason;
  }
  if (userAgent) {
    details.userAgent = String(userAgent).slice(0, 512);
  }
  return details;
}

export function createAuthService({
  config,
  repository,
  rateLimiter,
  password,
  tokens,
  now = () => new Date(),
}) {
  async function failLogin({ user, reason, email, ip, userAgent }) {
    await repository.insertAuditLog({
      actorId: user?.id ?? null,
      action: AUTH_AUDIT_ACTIONS.LOGIN_FAILED,
      entityType: user ? 'user' : null,
      entityId: user?.id ?? null,
      details: auditDetails(reason, userAgent),
      ip,
    });

    await rateLimiter.recordFailure({ email, ip });
    throw invalidCredentials();
  }

  async function login({ email, password: providedPassword, ip, userAgent = null }) {
    const normalizedEmail = normalizeEmail(email);
    await rateLimiter.check({ email: normalizedEmail, ip });

    const user = await repository.findUserByEmail(normalizedEmail);

    if (!user) {
      await password.verifyDummyPassword(providedPassword);
      await failLogin({
        user: null,
        reason: 'unknown_email',
        email: normalizedEmail,
        ip,
        userAgent,
      });
    }

    const passwordMatches = await password.verifyPassword(user.passwordHash, providedPassword);

    if (!passwordMatches) {
      await failLogin({
        user,
        reason: 'invalid_password',
        email: normalizedEmail,
        ip,
        userAgent,
      });
    }

    if (!user.isActive) {
      await failLogin({
        user,
        reason: 'inactive_account',
        email: normalizedEmail,
        ip,
        userAgent,
      });
    }

    await rateLimiter.reset({ email: normalizedEmail, ip });

    const at = now();
    const refreshToken = tokens.generateRefreshToken();
    const tokenHash = tokens.hashRefreshToken(refreshToken);
    const familyId = randomUUID();
    const expiresAt = new Date(at.getTime() + tokens.REFRESH_TOKEN_TTL_MS);

    await repository.withTransaction(async (client) => {
      await repository.updateLastLogin(user.id, at, client);
      const refreshTokenId = await repository.insertRefreshToken(
        {
          userId: user.id,
          tokenHash,
          familyId,
          expiresAt,
          ip,
          userAgent,
        },
        client,
      );

      if (!refreshTokenId) {
        throw new Error('Failed to create refresh token');
      }

      await repository.insertAuditLog(
        {
          actorId: user.id,
          action: AUTH_AUDIT_ACTIONS.LOGIN_SUCCEEDED,
          entityType: 'user',
          entityId: user.id,
          details: auditDetails(null, userAgent),
          ip,
        },
        client,
      );
    });

    const accessToken = tokens.createAccessToken(
      {
        userId: user.id,
        role: user.role,
        tokenVersion: user.tokenVersion,
      },
      config.JWT_SECRET,
    );

    return { accessToken, refreshToken, user: toPublicUser(user) };
  }

  async function refresh({ refreshToken, ip, userAgent = null }) {
    if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
      throw invalidRefreshToken();
    }

    const presentedHash = tokens.hashRefreshToken(refreshToken);

    const outcome = await repository.withTransaction(async (client) => {
      const stored = await repository.findRefreshTokenForUpdate(presentedHash, client);
      if (!stored) {
        return null;
      }

      const at = now();

      if (stored.revokedAt || stored.replacedBy) {
        const revoked = await repository.revokeFamily(stored.familyId, at, client);
        if (revoked.length > 0) {
          await repository.bumpTokenVersion(stored.userId, client);
        }

        await repository.insertAuditLog(
          {
            actorId: stored.userId,
            action: AUTH_AUDIT_ACTIONS.REFRESH_REUSE_DETECTED,
            entityType: 'user',
            entityId: stored.userId,
            details: auditDetails('refresh_token_reuse', userAgent),
            ip,
          },
          client,
        );

        return { invalid: true };
      }

      if (new Date(stored.expiresAt).getTime() <= at.getTime()) {
        await repository.revokeRefreshToken(stored.id, at, client);
        return { invalid: true };
      }

      const user = await repository.findUserForUpdate(stored.userId, client);
      if (!user || !user.isActive) {
        await repository.revokeFamily(stored.familyId, at, client);
        return { invalid: true };
      }

      const newRefreshToken = tokens.generateRefreshToken();
      const newTokenHash = tokens.hashRefreshToken(newRefreshToken);
      const newTokenId = await repository.insertRefreshToken(
        {
          userId: user.id,
          tokenHash: newTokenHash,
          familyId: stored.familyId,
          expiresAt: new Date(at.getTime() + tokens.REFRESH_TOKEN_TTL_MS),
          ip,
          userAgent,
        },
        client,
      );

      if (!newTokenId) {
        throw new Error('Failed to rotate refresh token');
      }

      const replaced = await repository.markRefreshTokenReplaced(
        stored.id,
        newTokenId,
        at,
        client,
      );

      if (!replaced) {
        throw new Error('Failed to replace refresh token');
      }

      const accessToken = tokens.createAccessToken(
        {
          userId: user.id,
          role: user.role,
          tokenVersion: user.tokenVersion,
        },
        config.JWT_SECRET,
      );

      return {
        session: {
          accessToken,
          refreshToken: newRefreshToken,
          user: toPublicUser(user),
        },
      };
    });

    if (!outcome || outcome.invalid) {
      throw invalidRefreshToken();
    }

    return outcome.session;
  }

  async function logout({ refreshToken, ip, userAgent = null }) {
    if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
      return;
    }

    const presentedHash = tokens.hashRefreshToken(refreshToken);

    await repository.withTransaction(async (client) => {
      const stored = await repository.findRefreshTokenForUpdate(presentedHash, client);
      if (!stored) {
        return;
      }

      await repository.revokeRefreshToken(stored.id, now(), client);
      await repository.insertAuditLog(
        {
          actorId: stored.userId,
          action: AUTH_AUDIT_ACTIONS.LOGOUT,
          entityType: 'user',
          entityId: stored.userId,
          details: auditDetails(null, userAgent),
          ip,
        },
        client,
      );
    });
  }

  async function me({ userId }) {
    const user = await repository.findUserWithVenues(userId);
    if (!user || !user.isActive) {
      throw unauthenticated();
    }

    return {
      ...toPublicUser(user),
      venues: user.venues,
    };
  }

  async function changePassword({
    userId,
    currentPassword,
    newPassword,
    ip,
    userAgent = null,
  }) {
    const outcome = await repository.withTransaction(async (client) => {
      const user = await repository.findUserForUpdate(userId, client);
      if (!user || !user.isActive) {
        return { error: unauthenticated() };
      }

      const matches = await password.verifyPassword(user.passwordHash, currentPassword);
      if (!matches) {
        await repository.insertAuditLog(
          {
            actorId: user.id,
            action: AUTH_AUDIT_ACTIONS.PASSWORD_CHANGE_FAILED,
            entityType: 'user',
            entityId: user.id,
            details: auditDetails('invalid_current_password', userAgent),
            ip,
          },
          client,
        );

        return {
          error: new AppError(
            400,
            'INVALID_CURRENT_PASSWORD',
            'Current password is incorrect.',
          ),
        };
      }

      const policy = password.checkPasswordPolicy(newPassword, user.email);
      if (!policy.ok) {
        await repository.insertAuditLog(
          {
            actorId: user.id,
            action: AUTH_AUDIT_ACTIONS.PASSWORD_CHANGE_FAILED,
            entityType: 'user',
            entityId: user.id,
            details: {
              ...auditDetails('password_policy', userAgent),
              reasons: policy.reasons,
            },
            ip,
          },
          client,
        );

        return {
          error: new AppError(
            400,
            'PASSWORD_POLICY',
            'Password does not meet the requirements.',
            { reasons: policy.reasons },
          ),
        };
      }

      const passwordHash = await password.hashPassword(newPassword);
      const updated = await repository.updatePassword(user.id, passwordHash, client);
      if (!updated) {
        throw new Error('Failed to update password');
      }

      const at = now();
      await repository.bumpTokenVersion(user.id, client);
      await repository.revokeAllUserRefreshTokens(user.id, at, client);
      await repository.insertAuditLog(
        {
          actorId: user.id,
          action: AUTH_AUDIT_ACTIONS.PASSWORD_CHANGED,
          entityType: 'user',
          entityId: user.id,
          details: auditDetails(null, userAgent),
          ip,
        },
        client,
      );

      return { ok: true };
    });

    if (outcome.error) {
      throw outcome.error;
    }
  }

  return { login, refresh, logout, me, changePassword };
}
