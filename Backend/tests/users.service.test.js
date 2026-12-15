import { describe, expect, it, vi } from 'vitest';

import {
  TEMPORARY_PASSWORD_ALPHABET,
  TEMPORARY_PASSWORD_LENGTH,
  checkPasswordPolicy,
  generateTemporaryPassword,
} from '../src/lib/password.js';
import { EmailConflictError } from '../src/modules/users/users.repository.js';
import {
  USER_AUDIT_ACTIONS,
  createUsersService,
} from '../src/modules/users/users.service.js';

const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const VENUE_A = '33333333-3333-4333-8333-333333333333';
const VENUE_B = '44444444-4444-4444-8444-444444444444';
const CURSOR_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SECOND_USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOW = new Date('2026-12-01T12:00:00.000Z');
const CREATED_AT = new Date('2026-01-02T03:04:05.000Z');

const VENUE_NAMES = Object.freeze({
  [VENUE_A]: 'Alpha Arena',
  [VENUE_B]: 'Beta Hall',
});

function toVenues(venueIds) {
  return venueIds.map((id) => ({ id, name: VENUE_NAMES[id] ?? 'Venue' }));
}

function makeUser(overrides = {}) {
  return {
    id: USER_ID,
    name: 'Target User',
    email: 'target@example.com',
    passwordHash: 'stored-hash',
    role: 'manager',
    isActive: true,
    mustChangePassword: false,
    tokenVersion: 3,
    lastLoginAt: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    venues: toVenues([VENUE_A, VENUE_B]),
    ...overrides,
  };
}

function publicShape(user, venues = toVenues([VENUE_A, VENUE_B])) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    mustChangePassword: user.mustChangePassword,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    venues,
  };
}

function createFakeRepository() {
  const calls = [];
  const client = { name: 'transaction-client' };
  const state = {
    existingEmailUser: null,
    user: makeUser(),
    venueIds: [VENUE_A, VENUE_B],
    activeVenueIds: [VENUE_A, VENUE_B],
    otherActiveAdmins: 1,
    listRows: [],
    createdUser: null,
    createUserError: null,
    updatePasswordResult: true,
    findUserByIdResult: undefined,
    findUserForUpdateResult: undefined,
    findUserWithVenuesResult: undefined,
    auditEntries: [],
  };

  function record(name, args) {
    calls.push({ name, args });
  }

  const repository = {
    calls,
    withTransaction: vi.fn(async (fn) => {
      record('withTransaction', []);
      return fn(client);
    }),

    findUserByEmail: vi.fn(async (email) => {
      record('findUserByEmail', [email]);
      return state.existingEmailUser;
    }),

    findUserById: vi.fn(async (userId) => {
      record('findUserById', [userId]);
      return state.findUserByIdResult !== undefined
        ? state.findUserByIdResult
        : state.user;
    }),

    findUserForUpdate: vi.fn(async (userId) => {
      record('findUserForUpdate', [userId]);
      return state.findUserForUpdateResult !== undefined
        ? state.findUserForUpdateResult
        : state.user;
    }),

    findUserWithVenues: vi.fn(async (userId) => {
      record('findUserWithVenues', [userId]);
      if (state.findUserWithVenuesResult !== undefined) {
        return state.findUserWithVenuesResult;
      }
      const base = state.updatedUser ?? state.user;
      return { ...base, venues: toVenues(state.venueIds) };
    }),

    findVenueIdsForUser: vi.fn(async (userId) => {
      record('findVenueIdsForUser', [userId]);
      return [...state.venueIds];
    }),

    findActiveVenueIds: vi.fn(async (venueIds) => {
      record('findActiveVenueIds', [venueIds]);
      return venueIds.filter((id) => state.activeVenueIds.includes(id));
    }),

    countOtherActiveAdmins: vi.fn(async (userId) => {
      record('countOtherActiveAdmins', [userId]);
      return state.otherActiveAdmins;
    }),

    acquireRoleMutationLock: vi.fn(async () => {
      record('acquireRoleMutationLock', []);
    }),

    createUser: vi.fn(async (data) => {
      record('createUser', [data]);
      if (state.createUserError) {
        throw state.createUserError;
      }
      const created = makeUser({ ...data, id: USER_ID, venues: [] });
      state.user = created;
      state.createdUser = created;
      return created;
    }),

    updateUser: vi.fn(async (userId, changes) => {
      record('updateUser', [userId, changes]);
      state.updatedUser = { ...state.user, ...changes };
      return state.updatedUser;
    }),

    setUserVenues: vi.fn(async (userId, venueIds) => {
      record('setUserVenues', [userId, venueIds]);
      state.venueIds = [...venueIds];
    }),

    updatePassword: vi.fn(async (userId, passwordHash) => {
      record('updatePassword', [userId, passwordHash]);
      return state.updatePasswordResult;
    }),

    bumpTokenVersion: vi.fn(async (userId) => {
      record('bumpTokenVersion', [userId]);
      return (state.user.tokenVersion ?? 0) + 1;
    }),

    revokeAllUserRefreshTokens: vi.fn(async (userId, revokedAt) => {
      record('revokeAllUserRefreshTokens', [userId, revokedAt]);
      return ['refresh-token-id'];
    }),

    insertAuditLog: vi.fn(async (entry) => {
      record('insertAuditLog', [entry]);
      state.auditEntries.push(entry);
      return state.auditEntries.length;
    }),

    listUsers: vi.fn(async (args) => {
      record('listUsers', [args]);
      return state.listRows;
    }),
  };

  return { repository, state, calls, client };
}

function createFakePassword() {
  return {
    generateTemporaryPassword: vi.fn(() => 'Temporary-Pass-123'),
    hashPassword: vi.fn(async () => 'hashed-value'),
  };
}

describe('createUser', () => {
  it('creates a user, returns the public shape and writes audit details', async () => {
    const { repository, state, client } = createFakeRepository();
    const password = createFakePassword();
    const service = createUsersService({ repository, password, now: () => NOW });

    const result = await service.createUser({
      actorId: ACTOR_ID,
      input: {
        name: 'New User',
        email: '  New.User@Example.COM ',
        role: 'manager',
        venueIds: [VENUE_B, VENUE_A, VENUE_B],
      },
      ip: '203.0.113.5',
    });

    expect(password.generateTemporaryPassword).toHaveBeenCalledWith(
      'new.user@example.com',
    );
    expect(password.hashPassword).toHaveBeenCalledWith('Temporary-Pass-123');
    expect(result).toEqual({
      user: publicShape(
        makeUser({
          name: 'New User',
          email: 'new.user@example.com',
          mustChangePassword: true,
        }),
        toVenues([VENUE_A, VENUE_B]),
      ),
      temporaryPassword: 'Temporary-Pass-123',
    });
    expect(result.user).not.toHaveProperty('passwordHash');
    expect(result.user).not.toHaveProperty('tokenVersion');
    expect(repository.setUserVenues).toHaveBeenCalledWith(
      USER_ID,
      [VENUE_A, VENUE_B],
      client,
    );
    expect(repository.insertAuditLog).toHaveBeenCalledWith(
      {
        actorId: ACTOR_ID,
        action: USER_AUDIT_ACTIONS.CREATED,
        entityType: 'user',
        entityId: USER_ID,
        details: {
          changedFields: ['name', 'email', 'role', 'venueIds'],
          roleBefore: null,
          roleAfter: 'manager',
          venueIdsAdded: [VENUE_A, VENUE_B],
          venueIdsRemoved: [],
        },
        ip: '203.0.113.5',
      },
      client,
    );
    expect(JSON.stringify(state.auditEntries)).not.toContain('Temporary-Pass-123');
    expect(JSON.stringify(state.auditEntries)).not.toContain('hashed-value');
  });

  it('maps an existing email to EMAIL_CONFLICT before starting a transaction', async () => {
    const { repository, state } = createFakeRepository();
    state.existingEmailUser = makeUser({ email: 'taken@example.com' });
    const service = createUsersService({
      repository,
      password: createFakePassword(),
    });

    await expect(
      service.createUser({
        actorId: ACTOR_ID,
        input: {
          name: 'New User',
          email: 'Taken@Example.com',
          role: 'manager',
          venueIds: [VENUE_A],
        },
        ip: '203.0.113.5',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'EMAIL_CONFLICT' });
    expect(repository.withTransaction).not.toHaveBeenCalled();
  });

  it('maps a repository email conflict during insert to EMAIL_CONFLICT', async () => {
    const { repository, state } = createFakeRepository();
    state.createUserError = new EmailConflictError();
    const service = createUsersService({
      repository,
      password: createFakePassword(),
    });

    await expect(
      service.createUser({
        actorId: ACTOR_ID,
        input: {
          name: 'New User',
          email: 'new@example.com',
          role: 'manager',
          venueIds: [VENUE_A],
        },
        ip: '203.0.113.5',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'EMAIL_CONFLICT' });
    expect(repository.insertAuditLog).not.toHaveBeenCalled();
  });

  it('maps an inactive or missing venue to INVALID_VENUES', async () => {
    const { repository, state } = createFakeRepository();
    state.activeVenueIds = [VENUE_A];
    const service = createUsersService({
      repository,
      password: createFakePassword(),
    });

    await expect(
      service.createUser({
        actorId: ACTOR_ID,
        input: {
          name: 'New User',
          email: 'new@example.com',
          role: 'manager',
          venueIds: [VENUE_A, VENUE_B],
        },
        ip: '203.0.113.5',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_VENUES' });
    expect(repository.createUser).not.toHaveBeenCalled();
    expect(repository.insertAuditLog).not.toHaveBeenCalled();
  });
});

describe('updateUser', () => {
  it.each([
    ['demotion', { role: 'manager' }],
    ['deactivation', { isActive: false }],
  ])('rejects self %s before opening a transaction', async (_label, input) => {
    const { repository } = createFakeRepository();
    const service = createUsersService({
      repository,
      password: createFakePassword(),
    });

    await expect(
      service.updateUser({
        actorId: USER_ID,
        userId: USER_ID,
        input,
        ip: '203.0.113.5',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'CANNOT_MODIFY_SELF' });
    expect(repository.withTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['demotion', { role: 'manager' }],
    ['deactivation', { isActive: false }],
  ])('rejects %s of the last active admin', async (_label, input) => {
    const { repository, state, client } = createFakeRepository();
    state.user = makeUser({ role: 'admin', isActive: true });
    state.venueIds = [VENUE_A];
    state.activeVenueIds = [VENUE_A];
    state.otherActiveAdmins = 0;
    const service = createUsersService({
      repository,
      password: createFakePassword(),
    });

    await expect(
      service.updateUser({
        actorId: ACTOR_ID,
        userId: USER_ID,
        input,
        ip: '203.0.113.5',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'LAST_ADMIN' });
    expect(repository.countOtherActiveAdmins).toHaveBeenCalledWith(USER_ID, client);
    expect(repository.updateUser).not.toHaveBeenCalled();
    expect(repository.insertAuditLog).not.toHaveBeenCalled();
  });

  it('takes the advisory lock before locking the user row', async () => {
    const { repository, state, calls } = createFakeRepository();
    state.user = makeUser({ role: 'manager', isActive: true });
    state.venueIds = [VENUE_A];
    state.activeVenueIds = [VENUE_A];
    const service = createUsersService({
      repository,
      password: createFakePassword(),
      now: () => NOW,
    });

    await service.updateUser({
      actorId: ACTOR_ID,
      userId: USER_ID,
      input: { isActive: false },
      ip: '203.0.113.5',
    });

    const names = calls.map((call) => call.name);
    expect(names.indexOf('acquireRoleMutationLock')).toBeGreaterThan(-1);
    expect(names.indexOf('acquireRoleMutationLock')).toBeLessThan(
      names.indexOf('findUserForUpdate'),
    );
  });

  it('calls the cleanup hook with the transaction client, removed venues and reporter flag before audit', async () => {
    const { repository, state, client } = createFakeRepository();
    state.user = makeUser({ role: 'manager', isActive: true });
    state.venueIds = [VENUE_A, VENUE_B];
    state.activeVenueIds = [VENUE_A, VENUE_B];
    const cleanup = vi.fn(async () => {});
    const service = createUsersService({
      repository,
      password: createFakePassword(),
      now: () => NOW,
      onTeamMembershipCleanup: cleanup,
    });

    await service.updateUser({
      actorId: ACTOR_ID,
      userId: USER_ID,
      input: { role: 'reporter', venueIds: [VENUE_A] },
      ip: '203.0.113.5',
    });

    expect(cleanup).toHaveBeenCalledWith({
      db: client,
      userId: USER_ID,
      removedVenueIds: [VENUE_B],
      roleChangedToReporter: true,
    });
    expect(cleanup.mock.invocationCallOrder[0]).toBeGreaterThan(
      repository.setUserVenues.mock.invocationCallOrder[0],
    );
    expect(cleanup.mock.invocationCallOrder[0]).toBeLessThan(
      repository.insertAuditLog.mock.invocationCallOrder[0],
    );
    expect(repository.insertAuditLog).toHaveBeenCalledWith(
      {
        actorId: ACTOR_ID,
        action: USER_AUDIT_ACTIONS.UPDATED,
        entityType: 'user',
        entityId: USER_ID,
        details: {
          changedFields: ['role', 'venueIds'],
          roleBefore: 'manager',
          roleAfter: 'reporter',
          venueIdsAdded: [],
          venueIdsRemoved: [VENUE_B],
        },
        ip: '203.0.113.5',
      },
      client,
    );
  });

  it('triggers cleanup on a role-only promotion to admin', async () => {
    const { repository, state, client } = createFakeRepository();
    state.user = makeUser({ role: 'manager', isActive: true });
    state.venueIds = [VENUE_A];
    state.activeVenueIds = [VENUE_A];
    const cleanup = vi.fn(async () => {});
    const service = createUsersService({
      repository,
      password: createFakePassword(),
      now: () => NOW,
      onTeamMembershipCleanup: cleanup,
    });

    await service.updateUser({
      actorId: ACTOR_ID,
      userId: USER_ID,
      input: { role: 'admin' },
      ip: '203.0.113.5',
    });

    expect(cleanup).toHaveBeenCalledWith({
      db: client,
      userId: USER_ID,
      removedVenueIds: [],
      roleChangedToReporter: false,
    });
  });

  it('triggers cleanup on a role-only move to responder', async () => {
    const { repository, state, client } = createFakeRepository();
    state.user = makeUser({ role: 'manager', isActive: true });
    state.venueIds = [VENUE_A];
    state.activeVenueIds = [VENUE_A];
    const cleanup = vi.fn(async () => {});
    const service = createUsersService({
      repository,
      password: createFakePassword(),
      now: () => NOW,
      onTeamMembershipCleanup: cleanup,
    });

    await service.updateUser({
      actorId: ACTOR_ID,
      userId: USER_ID,
      input: { role: 'responder' },
      ip: '203.0.113.5',
    });

    expect(cleanup).toHaveBeenCalledWith({
      db: client,
      userId: USER_ID,
      removedVenueIds: [],
      roleChangedToReporter: false,
    });
  });

  it('bumps token version and revokes refresh tokens on deactivation', async () => {
    const { repository, state, client } = createFakeRepository();
    state.user = makeUser({ role: 'manager', isActive: true });
    state.venueIds = [VENUE_A];
    state.activeVenueIds = [VENUE_A];
    const service = createUsersService({
      repository,
      password: createFakePassword(),
      now: () => NOW,
    });

    await service.updateUser({
      actorId: ACTOR_ID,
      userId: USER_ID,
      input: { isActive: false },
      ip: '198.51.100.7',
    });

    expect(repository.bumpTokenVersion).toHaveBeenCalledWith(USER_ID, client);
    expect(repository.revokeAllUserRefreshTokens).toHaveBeenCalledWith(
      USER_ID,
      NOW,
      client,
    );
    expect(repository.insertAuditLog).toHaveBeenCalledWith(
      {
        actorId: ACTOR_ID,
        action: USER_AUDIT_ACTIONS.UPDATED,
        entityType: 'user',
        entityId: USER_ID,
        details: {
          changedFields: ['isActive'],
          roleBefore: 'manager',
          roleAfter: 'manager',
          venueIdsAdded: [],
          venueIdsRemoved: [],
        },
        ip: '198.51.100.7',
      },
      client,
    );
  });
});

describe('resetPassword', () => {
  it('resets the password, bumps token version, revokes refresh tokens and audits without the password', async () => {
    const { repository, state, client } = createFakeRepository();
    const password = {
      generateTemporaryPassword: vi.fn(() => 'Reset-Pass-456'),
      hashPassword: vi.fn(async () => 'reset-hash'),
    };
    const service = createUsersService({
      repository,
      password,
      now: () => NOW,
    });

    const result = await service.resetPassword({
      actorId: ACTOR_ID,
      userId: USER_ID,
      ip: '192.0.2.9',
    });

    expect(result).toEqual({ temporaryPassword: 'Reset-Pass-456' });
    expect(password.generateTemporaryPassword).toHaveBeenCalledWith(state.user.email);
    expect(repository.updatePassword).toHaveBeenCalledWith(
      USER_ID,
      'reset-hash',
      client,
    );
    expect(repository.bumpTokenVersion).toHaveBeenCalledWith(USER_ID, client);
    expect(repository.revokeAllUserRefreshTokens).toHaveBeenCalledWith(
      USER_ID,
      NOW,
      client,
    );
    expect(repository.insertAuditLog).toHaveBeenCalledWith(
      {
        actorId: ACTOR_ID,
        action: USER_AUDIT_ACTIONS.PASSWORD_RESET,
        entityType: 'user',
        entityId: USER_ID,
        details: {
          changedFields: ['mustChangePassword'],
          mustChangePassword: true,
        },
        ip: '192.0.2.9',
      },
      client,
    );
    expect(JSON.stringify(state.auditEntries)).not.toContain('Reset-Pass-456');
    expect(JSON.stringify(state.auditEntries)).not.toContain('reset-hash');
  });

  it('returns USER_NOT_FOUND without a transaction when the user is missing', async () => {
    const { repository, state } = createFakeRepository();
    state.findUserByIdResult = null;
    const service = createUsersService({
      repository,
      password: createFakePassword(),
    });

    await expect(
      service.resetPassword({
        actorId: ACTOR_ID,
        userId: USER_ID,
        ip: '192.0.2.9',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'USER_NOT_FOUND' });
    expect(repository.withTransaction).not.toHaveBeenCalled();
  });
});

describe('response shape', () => {
  it('returns the public user shape without secrets from getUser', async () => {
    const { repository, state } = createFakeRepository();
    const service = createUsersService({
      repository,
      password: createFakePassword(),
    });

    const user = await service.getUser({ userId: USER_ID });

    expect(user).toEqual(publicShape(state.user, toVenues([VENUE_A, VENUE_B])));
    expect(user).not.toHaveProperty('passwordHash');
    expect(user).not.toHaveProperty('tokenVersion');
  });
});

describe('listUsers cursor handling', () => {
  it('encodes the next cursor from the last returned row', async () => {
    const { repository, state } = createFakeRepository();
    const first = makeUser({
      id: CURSOR_USER_ID,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const second = makeUser({
      id: SECOND_USER_ID,
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
    });
    state.listRows = [first, second];
    const service = createUsersService({
      repository,
      password: createFakePassword(),
    });

    const result = await service.listUsers({ query: { limit: 1 } });

    expect(repository.listUsers).toHaveBeenCalledWith({
      filters: {
        role: undefined,
        venueId: undefined,
        isActive: undefined,
        search: undefined,
      },
      cursor: null,
      limit: 1,
    });
    expect(result.data).toEqual([publicShape(first, first.venues)]);
    expect(result.nextCursor).toBe(
      Buffer.from(
        JSON.stringify({
          createdAt: '2026-01-01T00:00:00.000Z',
          id: CURSOR_USER_ID,
        }),
        'utf8',
      ).toString('base64url'),
    );
  });

  it('decodes a supplied cursor before calling the repository', async () => {
    const { repository, state } = createFakeRepository();
    state.listRows = [];
    const cursor = Buffer.from(
      JSON.stringify({
        createdAt: '2026-01-01T00:00:00.000Z',
        id: CURSOR_USER_ID,
      }),
      'utf8',
    ).toString('base64url');
    const service = createUsersService({
      repository,
      password: createFakePassword(),
    });

    const result = await service.listUsers({
      query: { limit: 25, cursor },
    });

    expect(repository.listUsers).toHaveBeenCalledWith({
      filters: {
        role: undefined,
        venueId: undefined,
        isActive: undefined,
        search: undefined,
      },
      cursor: {
        createdAt: '2026-01-01T00:00:00.000Z',
        id: CURSOR_USER_ID,
      },
      limit: 25,
    });
    expect(result).toEqual({ data: [], nextCursor: null });
  });

  it('rejects an invalid cursor without querying the repository', async () => {
    const { repository } = createFakeRepository();
    const service = createUsersService({
      repository,
      password: createFakePassword(),
    });

    await expect(
      service.listUsers({ query: { limit: 25, cursor: 'not-a-cursor' } }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_CURSOR' });
    expect(repository.listUsers).not.toHaveBeenCalled();
  });
});

describe('temporary password generation', () => {
  it('creates a 24-character alphabet-compliant password absent from audit rows', async () => {
    const { repository, state } = createFakeRepository();
    const password = {
      generateTemporaryPassword,
      hashPassword: vi.fn(async () => 'temporary-hash'),
    };
    const service = createUsersService({
      repository,
      password,
      now: () => NOW,
    });

    const result = await service.createUser({
      actorId: ACTOR_ID,
      input: {
        name: 'Temp User',
        email: 'Temp.User@Example.com',
        role: 'manager',
        venueIds: [VENUE_A],
      },
      ip: '203.0.113.5',
    });

    expect(TEMPORARY_PASSWORD_LENGTH).toBe(24);
    expect(result.temporaryPassword).toHaveLength(TEMPORARY_PASSWORD_LENGTH);
    for (const character of result.temporaryPassword) {
      expect(TEMPORARY_PASSWORD_ALPHABET).toContain(character);
    }
    expect(
      checkPasswordPolicy(result.temporaryPassword, 'temp.user@example.com'),
    ).toEqual({ ok: true, reasons: [] });
    expect(password.hashPassword).toHaveBeenCalledWith(result.temporaryPassword);
    expect(JSON.stringify(state.auditEntries)).not.toContain(
      result.temporaryPassword,
    );
    expect(JSON.stringify(state.auditEntries)).not.toContain('temporary-hash');
  });
});

describe('updateUser audit and cleanup edge cases', () => {
  it('records changed fields, role before and after, and venue changes without email, name or password material', async () => {
    const { repository, state } = createFakeRepository();
    state.user = makeUser({
      name: 'Old Name',
      email: 'target@example.com',
      role: 'manager',
      isActive: true,
      passwordHash: 'stored-hash',
    });
    state.venueIds = [VENUE_A, VENUE_B];
    state.activeVenueIds = [VENUE_A, VENUE_B];
    const service = createUsersService({
      repository,
      password: createFakePassword(),
      now: () => NOW,
    });

    await service.updateUser({
      actorId: ACTOR_ID,
      userId: USER_ID,
      input: {
        name: 'New Name',
        role: 'reporter',
        venueIds: [VENUE_A],
      },
      ip: '203.0.113.5',
    });

    const audit = repository.insertAuditLog.mock.calls[0][0];
    expect(audit).toEqual({
      actorId: ACTOR_ID,
      action: USER_AUDIT_ACTIONS.UPDATED,
      entityType: 'user',
      entityId: USER_ID,
      details: {
        changedFields: ['name', 'role', 'venueIds'],
        roleBefore: 'manager',
        roleAfter: 'reporter',
        venueIdsAdded: [],
        venueIdsRemoved: [VENUE_B],
      },
      ip: '203.0.113.5',
    });
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain('Old Name');
    expect(serialized).not.toContain('New Name');
    expect(serialized).not.toContain('target@example.com');
    expect(serialized).not.toContain('stored-hash');
    expect(serialized).not.toContain('hashed-value');
  });

  it('triggers the cleanup hook with removedVenueIds for a venue-only update', async () => {
    const { repository, state, client } = createFakeRepository();
    state.user = makeUser({ role: 'manager', isActive: true });
    state.venueIds = [VENUE_A, VENUE_B];
    state.activeVenueIds = [VENUE_A, VENUE_B];
    const cleanup = vi.fn(async () => {});
    const service = createUsersService({
      repository,
      password: createFakePassword(),
      now: () => NOW,
      onTeamMembershipCleanup: cleanup,
    });

    await service.updateUser({
      actorId: ACTOR_ID,
      userId: USER_ID,
      input: { venueIds: [VENUE_A] },
      ip: '203.0.113.5',
    });

    expect(cleanup).toHaveBeenCalledWith({
      db: client,
      userId: USER_ID,
      removedVenueIds: [VENUE_B],
      roleChangedToReporter: false,
    });
    expect(repository.insertAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        details: {
          changedFields: ['venueIds'],
          roleBefore: 'manager',
          roleAfter: 'manager',
          venueIdsAdded: [],
          venueIdsRemoved: [VENUE_B],
        },
      }),
      client,
    );
  });
});

describe('updateUser empty patch', () => {
  it('rejects an empty patch before opening a transaction', async () => {
    const { repository } = createFakeRepository();
    const service = createUsersService({
      repository,
      password: createFakePassword(),
    });

    await expect(
      service.updateUser({
        actorId: ACTOR_ID,
        userId: USER_ID,
        input: {},
        ip: '203.0.113.5',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(repository.withTransaction).not.toHaveBeenCalled();
  });
});
