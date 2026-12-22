import express from 'express';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';

import {
  registerRouteDefinitions,
  routeDefinitions as defaultRouteDefinitions,
} from '../../src/config/routeDefinitions.js';
import { AppError } from '../../src/lib/errors.js';
import * as password from '../../src/lib/password.js';
import * as tokens from '../../src/lib/tokens.js';
import { venueScopeClause } from '../../src/lib/venueScope.js';
import { createAuthenticate } from '../../src/middleware/authenticate.js';
import { attachVenueScope } from '../../src/middleware/attachVenueScope.js';
import { authorize } from '../../src/middleware/authorize.js';
import { errorHandler } from '../../src/middleware/errorHandler.js';
import { notFound } from '../../src/middleware/notFound.js';
import { requestIdMiddleware } from '../../src/middleware/requestId.js';
import { requirePasswordChanged } from '../../src/middleware/requirePasswordChanged.js';
import { createAuthController } from '../../src/modules/auth/auth.controller.js';
import { createLoginRateLimiter } from '../../src/modules/auth/auth.rateLimit.js';
import { createAuthService } from '../../src/modules/auth/auth.service.js';
import { createFakeRedis } from './fakeRedis.js';

export const SECRET = 't'.repeat(32);
export const DEFAULT_PASSWORD = 'test-password-123';

export function makeFakeUser(overrides = {}) {
  return {
    id: randomUUID(),
    name: 'Test User',
    email: 'user@example.com',
    passwordHash: 'test-hash',
    role: 'manager',
    isActive: true,
    mustChangePassword: false,
    tokenVersion: 0,
    lastLoginAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    venues: [],
    ...overrides,
  };
}

function copyUser(user) {
  if (!user) {
    return null;
  }

  return {
    ...user,
    venues: (user.venues ?? []).map((venue) => ({ ...venue })),
  };
}

export function createFakeAuthRepository() {
  const state = {
    users: [],
    refreshTokens: [],
    audits: [],
  };

  let refreshId = 0;
  let auditId = 0;

  function findUser(predicate) {
    return state.users.find(predicate) ?? null;
  }

  function findRefreshToken(predicate) {
    return state.refreshTokens.find(predicate) ?? null;
  }

  function revokeRows(predicate, revokedAt) {
    const revoked = [];

    for (const row of state.refreshTokens) {
      if (!row.revokedAt && predicate(row)) {
        row.revokedAt = revokedAt;
        revoked.push(row.id);
      }
    }

    return revoked;
  }

  const repository = {
    async withTransaction(fn) {
      return fn(undefined);
    },

    async findUserByEmail(email) {
      const normalized = String(email ?? '').toLowerCase();
      return copyUser(findUser((user) => user.email.toLowerCase() === normalized));
    },

    async findUserById(userId) {
      return copyUser(findUser((user) => user.id === userId));
    },

    async findUserWithVenueIds(userId) {
      const user = findUser((row) => row.id === userId);
      if (!user) {
        return null;
      }

      const venueIds = (user.venues ?? [])
        .filter((venue) => venue.isActive)
        .map((venue) => venue.id)
        .sort();

      return { ...copyUser(user), venueIds };
    },

    async findUserForUpdate(userId) {
      return copyUser(findUser((user) => user.id === userId));
    },

    async findUserWithVenues(userId) {
      const user = findUser((row) => row.id === userId);
      if (!user) {
        return null;
      }

      const venues = (user.venues ?? [])
        .filter((venue) => venue.isActive)
        .sort((left, right) => left.name.localeCompare(right.name));

      return { ...copyUser(user), venues };
    },

    async updateLastLogin(userId, at) {
      const user = findUser((row) => row.id === userId);
      if (!user) {
        return false;
      }
      user.lastLoginAt = at;
      return true;
    },

    async insertRefreshToken({ userId, tokenHash, familyId, expiresAt, ip, userAgent }) {
      refreshId += 1;
      const id = `refresh-${refreshId}`;
      state.refreshTokens.push({
        id,
        userId,
        tokenHash,
        familyId,
        expiresAt,
        revokedAt: null,
        replacedBy: null,
        ip: ip ?? null,
        userAgent: userAgent ?? null,
        createdAt: new Date(),
      });
      return id;
    },

    async findRefreshTokenForUpdate(tokenHash) {
      const row = findRefreshToken((token) => token.tokenHash === tokenHash);
      return row ? { ...row } : null;
    },

    async markRefreshTokenReplaced(tokenId, replacedById, revokedAt) {
      const row = findRefreshToken((token) => token.id === tokenId);
      if (!row || row.revokedAt) {
        return false;
      }
      row.revokedAt = revokedAt;
      row.replacedBy = replacedById;
      return true;
    },

    async revokeRefreshToken(tokenId, revokedAt) {
      const row = findRefreshToken((token) => token.id === tokenId);
      if (!row || row.revokedAt) {
        return false;
      }
      row.revokedAt = revokedAt;
      return true;
    },

    async revokeFamily(familyId, revokedAt) {
      return revokeRows((row) => row.familyId === familyId, revokedAt);
    },

    async revokeAllUserRefreshTokens(userId, revokedAt) {
      return revokeRows((row) => row.userId === userId, revokedAt);
    },

    async bumpTokenVersion(userId) {
      const user = findUser((row) => row.id === userId);
      if (!user) {
        return null;
      }
      user.tokenVersion += 1;
      return user.tokenVersion;
    },

    async updatePassword(userId, passwordHash) {
      const user = findUser((row) => row.id === userId);
      if (!user) {
        return false;
      }
      user.passwordHash = passwordHash;
      user.mustChangePassword = false;
      return true;
    },

    async insertAuditLog(entry) {
      auditId += 1;
      const id = String(auditId);
      state.audits.push({ ...entry, id, createdAt: new Date() });
      return id;
    },
  };

  return { repository, state };
}

export function createAuthTestApp({
  repository,
  config = {},
  now,
  dependencies = {},
  definitions = defaultRouteDefinitions,
  extraRouteDefinitions = [],
} = {}) {
  const authConfig = { NODE_ENV: 'test', JWT_SECRET: SECRET, ...config };
  const repo = repository ?? createFakeAuthRepository().repository;
  const redis = createFakeRedis();
  const rateLimiter = createLoginRateLimiter({ redis });
  const authService = createAuthService({
    config: authConfig,
    repository: repo,
    rateLimiter,
    password,
    tokens,
    ...(now ? { now } : {}),
  });
  const authController = createAuthController({ authService, config: authConfig });
  const authenticate = createAuthenticate({
    repository: repo,
    tokens,
    secret: authConfig.JWT_SECRET,
  });

  const app = express();
  app.use(requestIdMiddleware);
  app.use(express.json());
  app.use(cookieParser());
  const baseDependencies = {
    healthController: { check: async () => ({ status: 'ok', dependencies: {} }) },
    authController,
    usersController: createRouteDependencies().usersController,
    venuesController: createRouteDependencies().venuesController,
    locationsController: createRouteDependencies().locationsController,
    teamsController: createRouteDependencies().teamsController,
    incidentsController: createRouteDependencies().incidentsController,
    authenticate,
    authorize,
    requirePasswordChanged,
    attachVenueScope,
  };

  registerRouteDefinitions(
    app,
    { ...baseDependencies, ...dependencies },
    [...definitions, ...extraRouteDefinitions],
  );
  app.use(notFound);
  app.use(errorHandler({ error() {} }));

  return { app, repository: repo, redis, config: authConfig };
}

export function createRouteDependencies() {
  const handler = (_req, _res, next) => next();

  return {
    healthController: { check: handler },
    authController: {
      login: handler,
      refresh: handler,
      logout: handler,
      me: handler,
      changePassword: handler,
    },
    usersController: {
      create: handler,
      list: handler,
      get: handler,
      update: handler,
      resetPassword: handler,
    },
    venuesController: {
      create: handler,
      list: handler,
      get: handler,
      update: handler,
    },
    locationsController: {
      create: handler,
      list: handler,
      get: handler,
      update: handler,
    },
    teamsController: {
      create: handler,
      list: handler,
      get: handler,
      update: handler,
      addMember: handler,
      updateMember: handler,
      removeMember: handler,
    },
    incidentsController: {
      create: handler,
      list: handler,
      get: handler,
      update: handler,
      assign: handler,
      transition: handler,
      addComment: handler,
      getTimeline: handler,
    },
    authenticate: handler,
    authorize: () => handler,
    requirePasswordChanged: handler,
    attachVenueScope: handler,
  };
}

export function createVenueScopeTestDefinition({ pool }) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('A database pool is required for the venue scope test route.');
  }

  return {
    method: 'get',
    path: '/test/venues/:venueId',
    auth: 'bearer',
    permission: 'incidents:view',
    venueScoped: true,
    handler: () => async (req, res) => {
      const { sql, values } = venueScopeClause(req.venueScope, {
        column: 'v.id',
        values: [req.params.venueId],
      });
      const { rows } = await pool.query(
        `SELECT v.id FROM venues v WHERE v.id = $1 AND ${sql}`,
        values,
      );

      if (!rows[0]) {
        throw new AppError(404, 'NOT_FOUND', 'Not found.');
      }

      res.json({ id: rows[0].id });
    },
  };
}

export function getRefreshCookie(response) {
  const cookies = response.headers['set-cookie'] ?? [];

  for (const cookie of cookies) {
    const match = /^refresh_token=([^;]*)/.exec(cookie);
    if (match) {
      return match[1];
    }
  }

  return null;
}
