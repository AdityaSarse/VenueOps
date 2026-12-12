import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AppError } from '../src/lib/errors.js';
import { createAuthenticate } from '../src/middleware/authenticate.js';
import { attachVenueScope } from '../src/middleware/attachVenueScope.js';
import { authorize } from '../src/middleware/authorize.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { requestIdMiddleware } from '../src/middleware/requestId.js';
import { requirePasswordChanged } from '../src/middleware/requirePasswordChanged.js';
import { validateBody } from '../src/middleware/validateBody.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const VENUE_ID = '22222222-2222-4222-8222-222222222222';

const ACTIVE_USER = {
  id: USER_ID,
  name: 'Test User',
  email: 'user@example.com',
  passwordHash: 'stored-hash',
  role: 'manager',
  isActive: true,
  mustChangePassword: false,
  tokenVersion: 2,
};

function makeApp(setup) {
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware);
  setup(app);
  app.use(errorHandler({ error: vi.fn() }));
  return app;
}

function makeAuthenticate({ repository, verifyAccessToken }) {
  return createAuthenticate({
    repository,
    tokens: { verifyAccessToken },
    secret: 'a'.repeat(32),
  });
}

describe('validateBody', () => {
  const schema = z
    .object({
      email: z.email(),
      password: z.string().min(1),
    })
    .strict();
  const app = makeApp((instance) => {
    instance.post('/validate', validateBody(schema), (req, res) => {
      res.json(req.validatedBody);
    });
  });

  it('stores parsed input on req.validatedBody', async () => {
    const response = await request(app)
      .post('/validate')
      .send({ email: 'user@example.com', password: 'secret' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ email: 'user@example.com', password: 'secret' });
  });

  it('returns field details for invalid input', async () => {
    const response = await request(app)
      .post('/validate')
      .send({ email: 'not-an-email', password: '' });

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Invalid request body.',
      requestId: response.headers['x-request-id'],
    });
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'email' }),
        expect.objectContaining({ field: 'password' }),
      ]),
    );
  });

  it('rejects unknown fields', async () => {
    const response = await request(app)
      .post('/validate')
      .send({ email: 'user@example.com', password: 'secret', extra: true });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('authenticate', () => {
  function setupAuthenticate(overrides = {}) {
    const repository = {
      findUserWithVenueIds: vi.fn().mockResolvedValue({
        ...ACTIVE_USER,
        venueIds: [VENUE_ID],
      }),
      ...overrides.repository,
    };
    const verifyAccessToken = overrides.verifyAccessToken ?? vi.fn().mockReturnValue({
      sub: USER_ID,
      role: 'admin',
      ver: 2,
    });

    const app = makeApp((instance) => {
      instance.get(
        '/protected',
        makeAuthenticate({ repository, verifyAccessToken }),
        (req, res) => {
          res.json(req.user);
        },
      );
    });

    return { app, repository, verifyAccessToken };
  }

  it('loads a fresh user and ignores the token role', async () => {
    const { app, repository, verifyAccessToken } = setupAuthenticate();

    const response = await request(app)
      .get('/protected')
      .set('authorization', 'Bearer access-token');

    expect(response.status).toBe(200);
    expect(verifyAccessToken).toHaveBeenCalledWith('access-token', 'a'.repeat(32));
    expect(repository.findUserWithVenueIds).toHaveBeenCalledWith(USER_ID);
    expect(response.body).toEqual({
      id: USER_ID,
      name: 'Test User',
      email: 'user@example.com',
      role: 'manager',
      isActive: true,
      mustChangePassword: false,
      tokenVersion: 2,
    });
  });

  it('rejects a missing or malformed authorization header', async () => {
    const { app, verifyAccessToken } = setupAuthenticate();

    const missing = await request(app).get('/protected');
    const malformed = await request(app)
      .get('/protected')
      .set('authorization', 'Basic access-token');

    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('UNAUTHENTICATED');
    expect(malformed.status).toBe(401);
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  it('rejects a token that fails verification', async () => {
    const { app } = setupAuthenticate({
      verifyAccessToken: vi.fn(() => {
        throw new Error('invalid token');
      }),
    });

    const response = await request(app)
      .get('/protected')
      .set('authorization', 'Bearer access-token');

    expect(response.status).toBe(401);
    expect(response.body.error).toMatchObject({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required.',
    });
  });

  it('rejects malformed token payloads', async () => {
    const { app } = setupAuthenticate({
      verifyAccessToken: vi.fn().mockReturnValue({ sub: USER_ID, ver: '2' }),
    });

    const response = await request(app)
      .get('/protected')
      .set('authorization', 'Bearer access-token');

    expect(response.status).toBe(401);
  });

  it('rejects missing, inactive, and stale users', async () => {
    const cases = [
      { repository: { findUserWithVenueIds: vi.fn().mockResolvedValue(null) } },
      {
        repository: {
          findUserWithVenueIds: vi.fn().mockResolvedValue({
            ...ACTIVE_USER,
            isActive: false,
            venueIds: [VENUE_ID],
          }),
        },
      },
      {
        repository: {
          findUserWithVenueIds: vi.fn().mockResolvedValue({
            ...ACTIVE_USER,
            tokenVersion: 1,
            venueIds: [VENUE_ID],
          }),
        },
      },
    ];

    for (const testCase of cases) {
      const { app } = setupAuthenticate(testCase);
      const response = await request(app)
        .get('/protected')
        .set('authorization', 'Bearer access-token');

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHENTICATED');
    }
  });

  it('builds scope from the fresh database role, not the token role', async () => {
    const repository = {
      findUserWithVenueIds: vi.fn().mockResolvedValue({
        ...ACTIVE_USER,
        role: 'manager',
        venueIds: [VENUE_ID],
      }),
    };
    const verifyAccessToken = vi.fn().mockReturnValue({
      sub: USER_ID,
      role: 'admin',
      ver: 2,
    });
    const app = makeApp((instance) => {
      instance.get(
        '/protected',
        makeAuthenticate({ repository, verifyAccessToken }),
        attachVenueScope,
        (req, res) => {
          res.json(req.venueScope);
        },
      );
    });

    const response = await request(app)
      .get('/protected')
      .set('authorization', 'Bearer access-token');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      isGlobal: false,
      venueIds: [VENUE_ID],
    });
  });
});

describe('authorize', () => {
  function setupAuthorize(user) {
    return makeApp((instance) => {
      instance.get(
        '/secure',
        (req, res, next) => {
          if (user) {
            req.user = user;
          }
          next();
        },
        authorize('users:manage'),
        (req, res) => {
          res.json({ ok: true });
        },
      );
    });
  }

  it('allows a role with the permission', async () => {
    const response = await request(setupAuthorize({ role: 'admin' })).get('/secure');

    expect(response.status).toBe(200);
  });

  it('rejects a role without the permission', async () => {
    const response = await request(setupAuthorize({ role: 'manager' })).get('/secure');

    expect(response.status).toBe(403);
    expect(response.body.error).toMatchObject({
      code: 'FORBIDDEN',
      message: 'You do not have permission to perform this action.',
    });
  });

  it('requires an authenticated user and a known permission', async () => {
    const missing = await request(setupAuthorize(null)).get('/secure');
    expect(missing.status).toBe(401);

    const unknown = await request(
      makeApp((instance) => {
        instance.get(
          '/secure',
          (req, res, next) => {
            req.user = { role: 'admin' };
            next();
          },
          authorize('not:a_permission'),
          (req, res) => res.json({ ok: true }),
        );
      }),
    ).get('/secure');
    expect(unknown.status).toBe(403);
  });
});

describe('requirePasswordChanged', () => {
  function setupRequire(user) {
    return makeApp((instance) => {
      instance.get(
        '/secure',
        (req, res, next) => {
          if (user) {
            req.user = user;
          }
          next();
        },
        requirePasswordChanged,
        (req, res) => res.json({ ok: true }),
      );
    });
  }

  it('rejects a temporary password user with PASSWORD_CHANGE_REQUIRED', async () => {
    const response = await request(
      setupRequire({ mustChangePassword: true }),
    ).get('/secure');

    expect(response.status).toBe(403);
    expect(response.body.error).toMatchObject({
      code: 'PASSWORD_CHANGE_REQUIRED',
      message: 'Password change required.',
    });
  });

  it('allows a user who changed their password', async () => {
    const response = await request(
      setupRequire({ mustChangePassword: false }),
    ).get('/secure');

    expect(response.status).toBe(200);
  });

  it('requires an authenticated user', async () => {
    const response = await request(setupRequire(null)).get('/secure');

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHENTICATED');
  });
});

describe('AppError', () => {
  it('keeps optional details', () => {
    const error = new AppError(400, 'CODE', 'Message', { field: 'email' });

    expect(error).toMatchObject({
      status: 400,
      code: 'CODE',
      message: 'Message',
      details: { field: 'email' },
    });
  });
});
