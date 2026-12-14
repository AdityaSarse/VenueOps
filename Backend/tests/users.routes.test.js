import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';

import { hashPassword } from '../src/lib/password.js';
import { authRouteDefinitions } from '../src/modules/auth/auth.routes.js';
import { createUsersController } from '../src/modules/users/users.controller.js';
import { usersRouteDefinitions } from '../src/modules/users/users.routes.js';
import { createUsersService } from '../src/modules/users/users.service.js';
import {
  DEFAULT_PASSWORD,
  createAuthTestApp,
  createFakeAuthRepository,
  makeFakeUser,
} from './helpers/authTestApp.js';

let passwordHash;

beforeAll(async () => {
  passwordHash = await hashPassword(DEFAULT_PASSWORD);
});

function createUsersRouteTestApp({ usersService, users = [] } = {}) {
  const { repository, state } = createFakeAuthRepository();
  state.users.push(...users);

  const usersController = createUsersController({ usersService });
  const { app } = createAuthTestApp({
    repository,
    dependencies: { usersController },
    definitions: [...authRouteDefinitions, ...usersRouteDefinitions],
  });

  return { app, repository, state };
}

function makeAdmin(overrides = {}) {
  return makeFakeUser({
    name: 'Route Admin',
    email: 'route-admin@example.com',
    passwordHash,
    role: 'admin',
    ...overrides,
  });
}

function login(app, email = 'route-admin@example.com') {
  return request(app).post('/auth/login').send({ email, password: DEFAULT_PASSWORD });
}

describe('users transaction error mapping', () => {
  it.each(['40P01', '40001'])(
    'maps PostgreSQL %s to a retryable 409 CONCURRENT_UPDATE without PostgreSQL text',
    async (code) => {
      const repository = {
        findUserByEmail: async () => null,
        withTransaction: async () => {
          const error = new Error(
            code === '40P01' ? 'deadlock detected' : 'serialization failure',
          );
          error.code = code;
          throw error;
        },
      };
      const usersService = createUsersService({
        repository,
        password: {
          generateTemporaryPassword: () => 'temporary-password',
          hashPassword: async () => 'hashed-password',
        },
      });
      const admin = makeAdmin();
      const { app } = createUsersRouteTestApp({
        usersService,
        users: [admin],
      });

      const session = await login(app, admin.email);
      expect(session.status).toBe(200);

      const response = await request(app)
        .post('/users')
        .set('authorization', `Bearer ${session.body.accessToken}`)
        .send({
          name: 'Concurrency Test',
          email: `concurrency-${code}@example.com`,
          role: 'admin',
          venueIds: [],
        });

      expect(response.status).toBe(409);
      expect(response.body.error).toMatchObject({
        code: 'CONCURRENT_UPDATE',
        message: 'Concurrent update conflict. Please retry.',
        details: { retryable: true },
      });

      const serialized = JSON.stringify(response.body);
      expect(serialized).not.toContain(code);
      expect(serialized).not.toContain('deadlock');
      expect(serialized).not.toContain('serialization');
      expect(serialized).not.toContain('PostgreSQL');
    },
  );
});
