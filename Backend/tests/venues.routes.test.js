import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { hashPassword } from '../src/lib/password.js';
import { createAccessToken } from '../src/lib/tokens.js';
import { authRouteDefinitions } from '../src/modules/auth/auth.routes.js';
import { createVenuesController } from '../src/modules/venues/venues.controller.js';
import { venuesRouteDefinitions } from '../src/modules/venues/venues.routes.js';
import { createVenuesService } from '../src/modules/venues/venues.service.js';
import {
  DEFAULT_PASSWORD,
  SECRET,
  createAuthTestApp,
  createFakeAuthRepository,
  makeFakeUser,
} from './helpers/authTestApp.js';

const VENUE_A = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Alpha Arena',
  isActive: true,
};
const VENUE_CLOSED = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  name: 'Closed Site',
  isActive: false,
};
const NOW = new Date('2026-12-15T10:00:00.000Z');
const UPDATED_AT = new Date('2026-12-15T10:05:00.000Z');

let passwordHash;

beforeAll(async () => {
  passwordHash = await hashPassword(DEFAULT_PASSWORD);
});

function makeVenue(overrides = {}) {
  return {
    id: VENUE_A.id,
    name: 'Alpha Arena',
    address: '1 Alpha Way',
    timezone: 'Asia/Kolkata',
    isActive: true,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function createFakeVenuesRepository() {
  const client = { name: 'transaction-client' };
  const state = {
    duplicateNameId: null,
    createVenueError: null,
    createResult: null,
    listRows: [makeVenue()],
    findByIdResult: makeVenue(),
    findForUpdateResult: makeVenue(),
    updateResult: null,
    audits: [],
  };

  const repository = {
    withTransaction: vi.fn(async (fn) => fn(client)),
    findVenueByName: vi.fn(async () => state.duplicateNameId),
    createVenue: vi.fn(async (input) => {
      if (state.createVenueError) {
        throw state.createVenueError;
      }
      return state.createResult ?? makeVenue(input);
    }),
    listVenues: vi.fn(async () => state.listRows),
    findVenueById: vi.fn(async () => state.findByIdResult),
    findVenueForUpdate: vi.fn(async () => state.findForUpdateResult),
    updateVenue: vi.fn(async (_venueId, changes) => {
      return (
        state.updateResult ?? {
          ...state.findForUpdateResult,
          ...changes,
          updatedAt: UPDATED_AT,
        }
      );
    }),
    insertAuditLog: vi.fn(async (entry) => {
      state.audits.push(entry);
      return 'audit-1';
    }),
  };

  return { repository, state, client };
}

function makeRoleUser(role, venues = [VENUE_A]) {
  return makeFakeUser({
    name: `${role} user`,
    email: `${role}@example.com`,
    passwordHash,
    role,
    mustChangePassword: false,
    venues,
  });
}

function authFor(user) {
  return {
    authorization: `Bearer ${createAccessToken(
      {
        userId: user.id,
        role: user.role,
        tokenVersion: user.tokenVersion,
      },
      SECRET,
    )}`,
  };
}

function createVenueRouteTestApp(venuesRepository = createFakeVenuesRepository().repository) {
  const { repository, state } = createFakeAuthRepository();
  const admin = makeRoleUser('admin');
  const manager = makeRoleUser('manager', [VENUE_A, VENUE_CLOSED]);
  const responder = makeRoleUser('responder', [VENUE_A, VENUE_CLOSED]);
  const reporter = makeRoleUser('reporter', [VENUE_A, VENUE_CLOSED]);
  state.users.push(admin, manager, responder, reporter);

  const venuesService = createVenuesService({ repository: venuesRepository });
  const venuesController = createVenuesController({ venuesService });
  const { app } = createAuthTestApp({
    repository,
    dependencies: { venuesController },
    definitions: [...authRouteDefinitions, ...venuesRouteDefinitions],
  });

  return { app, admin, manager, responder, reporter };
}

function expectNoStore(response) {
  expect(response.headers['cache-control']).toBe('no-store');
}

function expectPublicVenueShape(venue) {
  expect(Object.keys(venue).sort()).toEqual([
    'address',
    'createdAt',
    'id',
    'isActive',
    'name',
    'timezone',
    'updatedAt',
  ]);
}

describe('venues routes', () => {
  it.each([
    ['post', '/venues'],
    ['get', '/venues'],
    ['get', `/venues/${VENUE_A.id}`],
    ['patch', `/venues/${VENUE_A.id}`],
  ])('returns 401 for unauthenticated %s %s', async (method, path) => {
    const { app } = createVenueRouteTestApp();

    const response = await request(app)[method](path).send({});

    expect(response.status).toBe(401);
    expect(response.body.error).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('forbids non-admin users from creating and updating venues', async () => {
    const { app, manager, responder, reporter } = createVenueRouteTestApp();
    const body = { name: 'New Venue', timezone: 'UTC' };

    for (const user of [manager, responder, reporter]) {
      const created = await request(app).post('/venues').set(authFor(user)).send(body);
      expect(created.status).toBe(403);
      expect(created.body.error).toMatchObject({ code: 'FORBIDDEN' });
      expectNoStore(created);

      const updated = await request(app)
        .patch(`/venues/${VENUE_A.id}`)
        .set(authFor(user))
        .send({ name: 'Renamed Venue' });
      expect(updated.status).toBe(403);
      expect(updated.body.error).toMatchObject({ code: 'FORBIDDEN' });
      expectNoStore(updated);
    }
  });

  it('creates a venue as admin and returns the public shape', async () => {
    const { app, admin } = createVenueRouteTestApp();

    const response = await request(app)
      .post('/venues')
      .set(authFor(admin))
      .send({
        name: '  Delta Field  ',
        address: '  3 Delta Way  ',
        timezone: '  Asia/Kolkata  ',
      });

    expect(response.status).toBe(201);
    expect(response.body.venue).toMatchObject({
      name: 'Delta Field',
      address: '3 Delta Way',
      timezone: 'Asia/Kolkata',
      isActive: true,
    });
    expectPublicVenueShape(response.body.venue);
    expect(response.body.venue).not.toHaveProperty('password');
    expect(response.body.venue).not.toHaveProperty('created_at');
    expectNoStore(response);
    expect(response.body.error).toBeUndefined();
  });

  it('lists venues as admin with filters and pagination shape', async () => {
    const fake = createFakeVenuesRepository();
    fake.state.listRows = [makeVenue()];
    const { app, admin } = createVenueRouteTestApp(fake.repository);

    const response = await request(app)
      .get('/venues')
      .set(authFor(admin))
      .query({ active: 'true', search: 'alpha', limit: '50' });

    expect(response.status).toBe(200);
    expect(response.body.nextCursor).toBeNull();
    expect(response.body.data).toHaveLength(1);
    expectPublicVenueShape(response.body.data[0]);
    expect(fake.repository.listVenues).toHaveBeenCalledWith({
      scope: expect.objectContaining({ isGlobal: true }),
      filters: { active: true, search: 'alpha' },
      cursor: null,
      limit: 50,
    });
    expectNoStore(response);
  });

  it('rejects active=false for a non-admin list with 400 VALIDATION_ERROR', async () => {
    const { app, manager } = createVenueRouteTestApp();

    const response = await request(app)
      .get('/venues')
      .set(authFor(manager))
      .query({ active: 'false' });

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [
        {
          field: 'active',
          message: 'Non-admin users cannot list inactive venues.',
        },
      ],
    });
    expectNoStore(response);
  });

  it('returns 404 for a missing or out-of-scope venue', async () => {
    const fake = createFakeVenuesRepository();
    fake.state.findByIdResult = null;
    const { app, manager } = createVenueRouteTestApp(fake.repository);

    const response = await request(app)
      .get(`/venues/${VENUE_CLOSED.id}`)
      .set(authFor(manager));

    expect(response.status).toBe(404);
    expect(response.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expect(response.body.error.requestId).toEqual(expect.any(String));
    expectNoStore(response);
  });

  it('updates a venue as admin and returns the public shape', async () => {
    const { app, admin } = createVenueRouteTestApp();

    const response = await request(app)
      .patch(`/venues/${VENUE_A.id}`)
      .set(authFor(admin))
      .send({ name: 'Alpha Arena Prime', isActive: false });

    expect(response.status).toBe(200);
    expect(response.body.venue).toMatchObject({
      id: VENUE_A.id,
      name: 'Alpha Arena Prime',
      isActive: false,
      updatedAt: UPDATED_AT.toISOString(),
    });
    expectPublicVenueShape(response.body.venue);
    expectNoStore(response);
  });

  it('rejects unknown fields, invalid names, invalid time zones and empty patches', async () => {
    const { app, admin } = createVenueRouteTestApp();
    const privateValue = 'SHOULD_NOT_ECHO';

    const unknown = await request(app)
      .post('/venues')
      .set(authFor(admin))
      .send({ name: 'Arena', timezone: 'UTC', secret: privateValue });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(unknown.body)).not.toContain(privateValue);
    expectNoStore(unknown);

    const blank = await request(app)
      .post('/venues')
      .set(authFor(admin))
      .send({ name: '   ', timezone: 'UTC' });
    expect(blank.status).toBe(400);
    expect(blank.body.error.code).toBe('VALIDATION_ERROR');

    const timezone = await request(app)
      .post('/venues')
      .set(authFor(admin))
      .send({ name: 'Arena', timezone: 'Not/AZone' });
    expect(timezone.status).toBe(400);
    expect(timezone.body.error.details).toContainEqual(
      expect.objectContaining({ field: 'timezone' }),
    );

    const emptyPatch = await request(app)
      .patch(`/venues/${VENUE_A.id}`)
      .set(authFor(admin))
      .send({});
    expect(emptyPatch.status).toBe(400);
    expect(emptyPatch.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('maps duplicate names to 409 NAME_TAKEN on create and update', async () => {
    const fake = createFakeVenuesRepository();
    fake.state.duplicateNameId = VENUE_CLOSED.id;
    const { app, admin } = createVenueRouteTestApp(fake.repository);

    const created = await request(app)
      .post('/venues')
      .set(authFor(admin))
      .send({ name: 'Closed Site', timezone: 'UTC' });
    expect(created.status).toBe(409);
    expect(created.body.error).toMatchObject({ code: 'NAME_TAKEN' });
    expect(JSON.stringify(created.body)).not.toContain('venues_name_lower_key');
    expectNoStore(created);

    const updated = await request(app)
      .patch(`/venues/${VENUE_A.id}`)
      .set(authFor(admin))
      .send({ name: 'Closed Site' });
    expect(updated.status).toBe(409);
    expect(updated.body.error).toMatchObject({ code: 'NAME_TAKEN' });
    expectNoStore(updated);
  });

  it('returns 400 for an invalid venue id', async () => {
    const { app, admin } = createVenueRouteTestApp();

    const response = await request(app)
      .get('/venues/not-a-uuid')
      .set(authFor(admin));

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expectNoStore(response);
  });
});
