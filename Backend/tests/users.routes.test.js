import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';

import { hashPassword } from '../src/lib/password.js';
import { createAccessToken } from '../src/lib/tokens.js';
import { authRouteDefinitions } from '../src/modules/auth/auth.routes.js';
import { createUsersController } from '../src/modules/users/users.controller.js';
import { usersRouteDefinitions } from '../src/modules/users/users.routes.js';
import { createUsersService } from '../src/modules/users/users.service.js';
import {
  DEFAULT_PASSWORD,
  SECRET,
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

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const MISSING_ID = '99999999-9999-4999-8999-999999999999';
const CREATED_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MANAGER_ID = '33333333-3333-4333-8333-333333333333';
const RESPONDER_ID = '44444444-4444-4444-8444-444444444444';
const REPORTER_ID = '55555555-5555-4555-8555-555555555555';
const VENUE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VENUE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TEMP_PASSWORD = 'Temp-Pass-123';
const NOW = new Date('2026-12-01T12:00:00.000Z');

const VENUE_NAMES = Object.freeze({
  [VENUE_A]: 'Alpha Arena',
  [VENUE_B]: 'Beta Hall',
});

function toVenues(venueIds = []) {
  return venueIds.map((id) => ({ id, name: VENUE_NAMES[id] ?? 'Venue' }));
}

function makeDirectoryUser(overrides = {}) {
  return {
    id: OTHER_ID,
    name: 'Directory User',
    email: 'directory@example.com',
    passwordHash: 'stored-hash',
    role: 'manager',
    isActive: true,
    mustChangePassword: false,
    tokenVersion: 2,
    lastLoginAt: null,
    createdAt: new Date('2026-02-01T00:00:00.000Z'),
    updatedAt: new Date('2026-02-01T00:00:00.000Z'),
    venueIds: [VENUE_A],
    ...overrides,
  };
}

function createFakeUsersRepository() {
  const state = {
    users: new Map(),
    activeVenueIds: [VENUE_A, VENUE_B],
    otherActiveAdmins: 1,
    listRows: [],
    audits: [],
    createdUserId: CREATED_ID,
  };
  const client = { name: 'transaction-client' };

  function clone(user) {
    return user ? { ...user, venueIds: [...(user.venueIds ?? [])] } : null;
  }

  function withVenues(user) {
    if (!user) {
      return null;
    }
    return { ...clone(user), venues: toVenues(user.venueIds) };
  }

  function findById(userId) {
    return state.users.get(userId) ?? null;
  }

  const repository = {
    async withTransaction(fn) {
      return fn(client);
    },

    async findUserByEmail(email) {
      const normalized = String(email ?? '').toLowerCase();
      const found = [...state.users.values()].find(
        (user) => user.email.toLowerCase() === normalized,
      );
      return clone(found ?? null);
    },

    async findUserById(userId) {
      return clone(findById(userId));
    },

    async findUserForUpdate(userId) {
      return clone(findById(userId));
    },

    async findUserWithVenues(userId) {
      return withVenues(findById(userId));
    },

    async findVenueIdsForUser(userId) {
      return [...(findById(userId)?.venueIds ?? [])];
    },

    async findActiveVenueIds(venueIds) {
      return venueIds.filter((venueId) => state.activeVenueIds.includes(venueId));
    },

    async countOtherActiveAdmins() {
      return state.otherActiveAdmins;
    },

    async acquireRoleMutationLock() {},

    async createUser(data) {
      const user = {
        tokenVersion: 0,
        lastLoginAt: null,
        createdAt: new Date('2026-03-01T00:00:00.000Z'),
        updatedAt: new Date('2026-03-01T00:00:00.000Z'),
        venueIds: [],
        ...data,
        id: state.createdUserId,
      };
      state.users.set(user.id, user);
      return clone(user);
    },

    async updateUser(userId, changes) {
      const user = findById(userId);
      if (!user) {
        return null;
      }
      Object.assign(user, changes);
      return clone(user);
    },

    async setUserVenues(userId, venueIds) {
      const user = findById(userId);
      if (user) {
        user.venueIds = [...venueIds];
      }
    },

    async updatePassword(userId, passwordHash) {
      const user = findById(userId);
      if (!user) {
        return false;
      }
      user.passwordHash = passwordHash;
      user.mustChangePassword = true;
      return true;
    },

    async bumpTokenVersion(userId) {
      const user = findById(userId);
      if (!user) {
        return null;
      }
      user.tokenVersion += 1;
      return user.tokenVersion;
    },

    async revokeAllUserRefreshTokens() {
      return ['refresh-token-id'];
    },

    async insertAuditLog(entry) {
      state.audits.push(entry);
      return String(state.audits.length);
    },

    async listUsers() {
      return state.listRows.map((row) => withVenues(row));
    },
  };

  return { repository, state, client };
}

function makeAuthUser(id, role, overrides = {}) {
  return makeFakeUser({
    id,
    email: `${role}-route@example.com`,
    passwordHash,
    role,
    ...overrides,
  });
}

function tokenFor(user) {
  return createAccessToken(
    {
      userId: user.id,
      role: user.role,
      tokenVersion: user.tokenVersion,
    },
    SECRET,
  );
}

function createUsersApp({
  authUsers = [],
  seedUsers = [],
  activeVenueIds,
  otherActiveAdmins,
  listRows,
} = {}) {
  const { repository: authRepository, state: authState } = createFakeAuthRepository();
  authState.users.push(...authUsers);

  const {
    repository: usersRepository,
    state: usersState,
    client,
  } = createFakeUsersRepository();

  for (const user of seedUsers) {
    usersState.users.set(user.id, {
      ...user,
      venueIds: [...(user.venueIds ?? [])],
    });
  }

  if (activeVenueIds) {
    usersState.activeVenueIds = [...activeVenueIds];
  }
  if (otherActiveAdmins !== undefined) {
    usersState.otherActiveAdmins = otherActiveAdmins;
  }
  if (listRows) {
    usersState.listRows = listRows;
  }

  const usersService = createUsersService({
    repository: usersRepository,
    password: {
      generateTemporaryPassword: () => TEMP_PASSWORD,
      hashPassword: async () => 'temporary-hash',
    },
    now: () => NOW,
  });
  const usersController = createUsersController({ usersService });
  const { app } = createAuthTestApp({
    repository: authRepository,
    dependencies: { usersController },
    definitions: [...authRouteDefinitions, ...usersRouteDefinitions],
  });

  return {
    app,
    authRepository,
    authState,
    usersRepository,
    usersState,
    client,
    usersService,
  };
}

const USER_ENDPOINTS = Object.freeze([
  { method: 'post', path: '/users' },
  { method: 'get', path: '/users' },
  { method: 'get', path: `/users/${OTHER_ID}` },
  { method: 'patch', path: `/users/${OTHER_ID}` },
  { method: 'post', path: `/users/${OTHER_ID}/reset-password` },
]);

function send(app, method, path, token, body) {
  let req = request(app)[method](path);
  if (token) {
    req = req.set('authorization', `Bearer ${token}`);
  }
  if (body !== undefined) {
    req = req.send(body);
  }
  return req;
}

function serialized(response) {
  return JSON.stringify(response.body);
}

function expectErrorResponse(response, status, code, message) {
  expect(response.status).toBe(status);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.headers['x-request-id']).toBeTruthy();
  expect(response.body.error).toMatchObject({ code, message });
  expect(response.body.error.requestId).toBe(response.headers['x-request-id']);
}

function expectNoSecretMaterial(response) {
  const body = serialized(response);
  expect(body).not.toMatch(/passwordHash|tokenVersion|refreshToken/i);
  expect(body).not.toContain('stored-hash');
  expect(body).not.toContain('temporary-hash');
}

describe('users routes authentication', () => {
  it.each(USER_ENDPOINTS)(
    'returns 401 without a token for $method $path',
    async (endpoint) => {
      const { app } = createUsersApp();

      const response = await send(app, endpoint.method, endpoint.path);

      expectErrorResponse(
        response,
        401,
        'UNAUTHENTICATED',
        'Authentication required.',
      );
      expectNoSecretMaterial(response);
    },
  );

  it.each([
    ['manager', MANAGER_ID],
    ['responder', RESPONDER_ID],
    ['reporter', REPORTER_ID],
  ])('returns 403 FORBIDDEN for a %s on every users endpoint', async (role, id) => {
    const user = makeAuthUser(id, role);
    const { app } = createUsersApp({ authUsers: [user] });
    const token = tokenFor(user);

    for (const endpoint of USER_ENDPOINTS) {
      const response = await send(app, endpoint.method, endpoint.path, token);
      expectErrorResponse(
        response,
        403,
        'FORBIDDEN',
        'You do not have permission to perform this action.',
      );
      expectNoSecretMaterial(response);
    }
  });

  it.each(USER_ENDPOINTS)(
    'returns 403 PASSWORD_CHANGE_REQUIRED for an admin who must change the password on $method $path',
    async (endpoint) => {
      const admin = makeAuthUser(ADMIN_ID, 'admin', { mustChangePassword: true });
      const { app } = createUsersApp({ authUsers: [admin] });

      const response = await send(
        app,
        endpoint.method,
        endpoint.path,
        tokenFor(admin),
      );

      expectErrorResponse(
        response,
        403,
        'PASSWORD_CHANGE_REQUIRED',
        'Password change required.',
      );
      expectNoSecretMaterial(response);
    },
  );
});

describe('users route validation', () => {
  function setup() {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({ authUsers: [admin] });
    return { app, token: tokenFor(admin) };
  }

  it('rejects an invalid id param without echoing the submitted value', async () => {
    const { app, token } = setup();
    const submitted = 'leaked-param-value';

    const response = await send(app, 'get', `/users/${submitted}`, token);

    expectErrorResponse(
      response,
      400,
      'VALIDATION_ERROR',
      'Invalid request parameters.',
    );
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'id', message: expect.any(String) }),
      ]),
    );
    expect(serialized(response)).not.toContain(submitted);
    expectNoSecretMaterial(response);
  });

  it('rejects an invalid query param without echoing the submitted value', async () => {
    const { app, token } = setup();
    const submitted = 'leaked-query-value';

    const response = await send(
      app,
      'get',
      `/users?venueId=${submitted}`,
      token,
    );

    expectErrorResponse(
      response,
      400,
      'VALIDATION_ERROR',
      'Invalid query parameters.',
    );
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'venueId', message: expect.any(String) }),
      ]),
    );
    expect(serialized(response)).not.toContain(submitted);
    expectNoSecretMaterial(response);
  });

  it('rejects an invalid body without echoing the submitted values', async () => {
    const { app, token } = setup();
    const submitted = 'leaked-body-value';

    const response = await send(app, 'post', '/users', token, {
      name: 'Valid Name',
      email: submitted,
      role: 'admin',
      venueIds: [],
    });

    expectErrorResponse(
      response,
      400,
      'VALIDATION_ERROR',
      'Invalid request body.',
    );
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'email', message: expect.any(String) }),
      ]),
    );
    expect(serialized(response)).not.toContain(submitted);
    expect(serialized(response)).not.toContain('Valid Name');
    expectNoSecretMaterial(response);
  });

  it('rejects an empty update patch', async () => {
    const { app, token } = setup();

    const response = await send(app, 'patch', `/users/${OTHER_ID}`, token, {});

    expectErrorResponse(
      response,
      400,
      'VALIDATION_ERROR',
      'Invalid request body.',
    );
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'body', message: expect.any(String) }),
      ]),
    );
  });
});

describe('users route status codes', () => {
  it('returns 201 on create with the temporary password', async () => {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({ authUsers: [admin] });

    const response = await send(app, 'post', '/users', tokenFor(admin), {
      name: 'Created User',
      email: 'created@example.com',
      role: 'admin',
      venueIds: [],
    });

    expect(response.status).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.user).toMatchObject({
      id: CREATED_ID,
      name: 'Created User',
      email: 'created@example.com',
      role: 'admin',
    });
    expect(response.body.temporaryPassword).toBe(TEMP_PASSWORD);
    expectNoSecretMaterial(response);
  });

  it('returns 200 on list', async () => {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({
      authUsers: [admin],
      listRows: [makeDirectoryUser()],
    });

    const response = await send(app, 'get', '/users', tokenFor(admin));

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0]).toMatchObject({
      id: OTHER_ID,
      email: 'directory@example.com',
    });
    expect(response.body.nextCursor).toBeNull();
    expectNoSecretMaterial(response);
  });

  it('returns 200 on get', async () => {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({
      authUsers: [admin],
      seedUsers: [makeDirectoryUser()],
    });

    const response = await send(
      app,
      'get',
      `/users/${OTHER_ID}`,
      tokenFor(admin),
    );

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.user).toMatchObject({
      id: OTHER_ID,
      name: 'Directory User',
      venues: [{ id: VENUE_A, name: 'Alpha Arena' }],
    });
    expectNoSecretMaterial(response);
  });

  it('returns 200 on update', async () => {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({
      authUsers: [admin],
      seedUsers: [makeDirectoryUser()],
    });

    const response = await send(
      app,
      'patch',
      `/users/${OTHER_ID}`,
      tokenFor(admin),
      { name: 'Updated Name' },
    );

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.user).toMatchObject({
      id: OTHER_ID,
      name: 'Updated Name',
    });
    expectNoSecretMaterial(response);
  });

  it('returns 200 on reset-password with the temporary password', async () => {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({
      authUsers: [admin],
      seedUsers: [makeDirectoryUser()],
    });

    const response = await send(
      app,
      'post',
      `/users/${OTHER_ID}/reset-password`,
      tokenFor(admin),
    );

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.temporaryPassword).toBe(TEMP_PASSWORD);
    expectNoSecretMaterial(response);
  });
});

describe('users route application error mapping', () => {
  it('returns CANNOT_MODIFY_SELF for self demotion and self deactivation', async () => {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({ authUsers: [admin] });
    const token = tokenFor(admin);

    for (const body of [{ role: 'manager' }, { isActive: false }]) {
      const response = await send(
        app,
        'patch',
        `/users/${ADMIN_ID}`,
        token,
        body,
      );

      expectErrorResponse(
        response,
        409,
        'CANNOT_MODIFY_SELF',
        'Admins cannot deactivate or demote their own account.',
      );
      expectNoSecretMaterial(response);
    }
  });

  it('returns LAST_ADMIN when demoting the last active admin', async () => {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({
      authUsers: [admin],
      seedUsers: [
        makeDirectoryUser({ role: 'admin', isActive: true, venueIds: [VENUE_A] }),
      ],
      otherActiveAdmins: 0,
    });

    const response = await send(
      app,
      'patch',
      `/users/${OTHER_ID}`,
      tokenFor(admin),
      { role: 'manager' },
    );

    expectErrorResponse(
      response,
      409,
      'LAST_ADMIN',
      'At least one active admin is required.',
    );
    expectNoSecretMaterial(response);
  });

  it('returns EMAIL_CONFLICT when creating a user with an existing email', async () => {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({
      authUsers: [admin],
      seedUsers: [makeDirectoryUser()],
    });

    const response = await send(app, 'post', '/users', tokenFor(admin), {
      name: 'Duplicate Email',
      email: 'directory@example.com',
      role: 'admin',
      venueIds: [],
    });

    expectErrorResponse(response, 409, 'EMAIL_CONFLICT', 'Email already exists.');
    expectNoSecretMaterial(response);
  });

  it('returns INVALID_VENUES when a venue is missing or inactive', async () => {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({
      authUsers: [admin],
      activeVenueIds: [VENUE_A],
    });

    const response = await send(app, 'post', '/users', tokenFor(admin), {
      name: 'Invalid Venues',
      email: 'invalid-venues@example.com',
      role: 'manager',
      venueIds: [VENUE_A, VENUE_B],
    });

    expectErrorResponse(
      response,
      400,
      'INVALID_VENUES',
      'One or more venues are invalid or inactive.',
    );
    expectNoSecretMaterial(response);
  });

  it('returns USER_NOT_FOUND when getting a missing user', async () => {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({ authUsers: [admin] });

    const response = await send(
      app,
      'get',
      `/users/${MISSING_ID}`,
      tokenFor(admin),
    );

    expectErrorResponse(response, 404, 'USER_NOT_FOUND', 'User not found.');
    expectNoSecretMaterial(response);
  });
});

describe('users response cache control', () => {
  it('sets no-store on success and on every users error class', async () => {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const manager = makeAuthUser(MANAGER_ID, 'manager');
    const { app } = createUsersApp({
      authUsers: [admin, manager],
      seedUsers: [makeDirectoryUser()],
      listRows: [makeDirectoryUser()],
    });
    const token = tokenFor(admin);

    const responses = [
      await send(app, 'get', '/users', token),
      await send(app, 'post', '/users', token, {
        name: 'Cached User',
        email: 'cached@example.com',
        role: 'admin',
        venueIds: [],
      }),
      await send(app, 'get', `/users/${OTHER_ID}`, token),
      await send(app, 'patch', `/users/${OTHER_ID}`, token, {
        name: 'Cached Name',
      }),
      await send(app, 'post', `/users/${OTHER_ID}/reset-password`, token),
      await send(app, 'get', '/users'),
      await send(app, 'get', '/users', tokenFor(manager)),
      await send(app, 'get', '/users/leaked-param-value', token),
      await send(app, 'get', '/users?venueId=leaked-query-value', token),
      await send(app, 'post', '/users', token, {
        name: 'Cached User',
        email: 'leaked-body-value',
        role: 'admin',
        venueIds: [],
      }),
      await send(app, 'post', '/users', token, {
        name: 'Duplicate Email',
        email: 'directory@example.com',
        role: 'admin',
        venueIds: [],
      }),
    ];

    for (const response of responses) {
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });
});

describe('users response secrets', () => {
  async function runCrud(app, token) {
    return {
      create: await send(app, 'post', '/users', token, {
        name: 'Secret Check',
        email: 'secret-check@example.com',
        role: 'admin',
        venueIds: [],
      }),
      list: await send(app, 'get', '/users', token),
      get: await send(app, 'get', `/users/${OTHER_ID}`, token),
      update: await send(app, 'patch', `/users/${OTHER_ID}`, token, {
        name: 'Secret Check Updated',
      }),
      reset: await send(app, 'post', `/users/${OTHER_ID}/reset-password`, token),
    };
  }

  function setup() {
    const admin = makeAuthUser(ADMIN_ID, 'admin');
    const { app } = createUsersApp({
      authUsers: [admin],
      seedUsers: [makeDirectoryUser()],
      listRows: [makeDirectoryUser()],
    });
    return { app, token: tokenFor(admin) };
  }

  it('never exposes password hashes, token versions or refresh tokens', async () => {
    const { app, token } = setup();
    const responses = await runCrud(app, token);

    for (const response of Object.values(responses)) {
      expect(response.status).toBeGreaterThanOrEqual(200);
      expect(response.status).toBeLessThan(300);
      expectNoSecretMaterial(response);
    }
  });

  it('returns the temporary password only from create and reset', async () => {
    const { app, token } = setup();
    const responses = await runCrud(app, token);

    expect(responses.create.body.temporaryPassword).toBe(TEMP_PASSWORD);
    expect(responses.reset.body.temporaryPassword).toBe(TEMP_PASSWORD);

    for (const response of [
      responses.list,
      responses.get,
      responses.update,
    ]) {
      expect(response.body).not.toHaveProperty('temporaryPassword');
      expect(serialized(response)).not.toContain(TEMP_PASSWORD);
    }
  });
});

describe('users route definitions', () => {
  it('never declares a :venueId route', () => {
    for (const definition of usersRouteDefinitions) {
      expect(definition.path).not.toContain(':venueId');
      expect(definition.venueScoped).not.toBe(true);
    }
  });
});
