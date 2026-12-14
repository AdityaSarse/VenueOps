import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { hashPassword } from '../src/lib/password.js';
import { createAccessToken } from '../src/lib/tokens.js';
import { authRouteDefinitions } from '../src/modules/auth/auth.routes.js';
import { createLocationsController } from '../src/modules/locations/locations.controller.js';
import { locationsRouteDefinitions } from '../src/modules/locations/locations.routes.js';
import {
  LOCATION_AUDIT_ACTIONS,
  createLocationsService,
} from '../src/modules/locations/locations.service.js';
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
const VENUE_B = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  name: 'Beta Hall',
  isActive: true,
};
const LOCATION_ID = '11111111-1111-4111-8111-111111111111';
const PARENT_ID = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-15T10:00:00.000Z');
const UPDATED_AT = new Date('2026-12-15T10:05:00.000Z');

let passwordHash;

beforeAll(async () => {
  passwordHash = await hashPassword(DEFAULT_PASSWORD);
});

function makeLocation(overrides = {}) {
  return {
    id: LOCATION_ID,
    venueId: VENUE_A.id,
    parentId: null,
    name: 'Gate 1',
    kind: 'gate',
    isActive: true,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function createFakeLocationsRepository() {
  const client = { name: 'transaction-client' };
  const state = {
    venue: { id: VENUE_A.id, isActive: true },
    target: makeLocation(),
    parent: makeLocation({
      id: PARENT_ID,
      name: 'Parent Area',
      kind: 'area',
    }),
    listRows: [makeLocation()],
    parentDepth: 1,
    subtreeHeight: 0,
    inSubtree: false,
    deactivateCount: 0,
    createResult: null,
    updateResult: null,
    audits: [],
  };

  const repository = {
    withTransaction: vi.fn(async (fn) => fn(client)),
    lockVenueTree: vi.fn(async () => {}),
    findVenueForLocationRead: vi.fn(async () => state.venue),
    findVenueForLocationWrite: vi.fn(async () => state.venue),
    findLocationById: vi.fn(async () => state.target),
    listLocations: vi.fn(async () => state.listRows),
    findLocationForUpdate: vi.fn(async () => state.target),
    findParentForWrite: vi.fn(async () => state.parent),
    getParentDepth: vi.fn(async () => state.parentDepth),
    getSubtreeHeight: vi.fn(async () => state.subtreeHeight),
    isInSubtree: vi.fn(async () => state.inSubtree),
    createLocation: vi.fn(
      async ({ scope: _scope, venueId, parentId, name, kind, isActive }) =>
        state.createResult ??
        makeLocation({ venueId, parentId, name, kind, isActive }),
    ),
    updateLocation: vi.fn(
      async ({ scope: _scope, changes }) =>
        state.updateResult ?? {
          ...state.target,
          ...changes,
          updatedAt: UPDATED_AT,
        },
    ),
    deactivateSubtree: vi.fn(async () => state.deactivateCount),
    insertAuditLog: vi.fn(async (entry) => {
      state.audits.push(entry);
      return 'audit-1';
    }),
  };

  return { repository, state };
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

function createLocationRouteTestApp(locationsRepository = createFakeLocationsRepository().repository) {
  const { repository, state } = createFakeAuthRepository();
  const admin = makeRoleUser('admin', []);
  const manager = makeRoleUser('manager', [VENUE_A, VENUE_B]);
  const responder = makeRoleUser('responder', [VENUE_A, VENUE_B]);
  const reporter = makeRoleUser('reporter', [VENUE_A, VENUE_B]);
  state.users.push(admin, manager, responder, reporter);

  const locationsService = createLocationsService({ repository: locationsRepository });
  const locationsController = createLocationsController({ locationsService });
  const { app } = createAuthTestApp({
    repository,
    dependencies: { locationsController },
    definitions: [...authRouteDefinitions, ...locationsRouteDefinitions],
  });

  return { app, admin, manager, responder, reporter };
}

function expectNoStore(response) {
  expect(response.headers['cache-control']).toBe('no-store');
}

function expectPublicLocationShape(location) {
  expect(Object.keys(location).sort()).toEqual([
    'createdAt',
    'id',
    'isActive',
    'kind',
    'name',
    'parentId',
    'updatedAt',
    'venueId',
  ]);
}

describe('locations routes', () => {
  it.each([
    ['post', `/venues/${VENUE_A.id}/locations`],
    ['get', `/venues/${VENUE_A.id}/locations`],
    ['get', `/venues/${VENUE_A.id}/locations/${LOCATION_ID}`],
    ['patch', `/venues/${VENUE_A.id}/locations/${LOCATION_ID}`],
  ])('returns 401 for unauthenticated %s %s', async (method, path) => {
    const { app } = createLocationRouteTestApp();

    const response = await request(app)[method](path).send({});

    expect(response.status).toBe(401);
    expect(response.body.error).toMatchObject({ code: 'UNAUTHENTICATED' });
    expectNoStore(response);
  });

  it('forbids non-admin users from creating and updating locations', async () => {
    const fake = createFakeLocationsRepository();
    const { app, manager, responder, reporter } = createLocationRouteTestApp(fake.repository);
    const body = { name: 'New Gate', kind: 'gate' };

    for (const user of [manager, responder, reporter]) {
      const created = await request(app)
        .post(`/venues/${VENUE_A.id}/locations`)
        .set(authFor(user))
        .send(body);
      expect(created.status).toBe(403);
      expect(created.body.error).toMatchObject({ code: 'FORBIDDEN' });
      expectNoStore(created);

      const updated = await request(app)
        .patch(`/venues/${VENUE_A.id}/locations/${LOCATION_ID}`)
        .set(authFor(user))
        .send({ name: 'Renamed Gate' });
      expect(updated.status).toBe(403);
      expect(updated.body.error).toMatchObject({ code: 'FORBIDDEN' });
      expectNoStore(updated);
    }

    expect(fake.repository.createLocation).not.toHaveBeenCalled();
    expect(fake.repository.updateLocation).not.toHaveBeenCalled();
  });

  it('allows non-admin users to list and read locations', async () => {
    const { app, manager, responder, reporter } = createLocationRouteTestApp();

    for (const user of [manager, responder, reporter]) {
      const listed = await request(app)
        .get(`/venues/${VENUE_A.id}/locations`)
        .set(authFor(user));
      expect(listed.status).toBe(200);
      expectNoStore(listed);

      const fetched = await request(app)
        .get(`/venues/${VENUE_A.id}/locations/${LOCATION_ID}`)
        .set(authFor(user));
      expect(fetched.status).toBe(200);
      expectNoStore(fetched);
    }
  });

  it('creates a location as admin and returns the public shape', async () => {
    const fake = createFakeLocationsRepository();
    const { app, admin } = createLocationRouteTestApp(fake.repository);

    const response = await request(app)
      .post(`/venues/${VENUE_A.id}/locations`)
      .set(authFor(admin))
      .send({
        name: '  Gate 1  ',
        kind: 'gate',
        parentId: PARENT_ID,
      });

    expect(response.status).toBe(201);
    expect(response.body.location).toMatchObject({
      venueId: VENUE_A.id,
      parentId: PARENT_ID,
      name: 'Gate 1',
      kind: 'gate',
      isActive: true,
    });
    expectPublicLocationShape(response.body.location);
    expect(response.body.location).not.toHaveProperty('venue_id');
    expect(response.body.location).not.toHaveProperty('is_active');
    expectNoStore(response);
    expect(fake.repository.createLocation).toHaveBeenCalledWith(
      {
        scope: expect.objectContaining({ isGlobal: true }),
        venueId: VENUE_A.id,
        parentId: PARENT_ID,
        name: 'Gate 1',
        kind: 'gate',
        isActive: true,
      },
      expect.any(Object),
    );
    expect(fake.state.audits[0]).toMatchObject({
      actorId: admin.id,
      action: LOCATION_AUDIT_ACTIONS.CREATED,
      entityType: 'location',
      entityId: LOCATION_ID,
    });
  });

  it('lists locations with filters and the scoped list shape', async () => {
    const fake = createFakeLocationsRepository();
    fake.state.listRows = [makeLocation()];
    const { app, manager } = createLocationRouteTestApp(fake.repository);

    const response = await request(app)
      .get(`/venues/${VENUE_A.id}/locations`)
      .set(authFor(manager))
      .query({ active: 'true', kind: 'gate' });

    expect(response.status).toBe(200);
    expect(response.body.hasMore).toBe(false);
    expect(response.body.data).toHaveLength(1);
    expectPublicLocationShape(response.body.data[0]);
    expectNoStore(response);
    expect(fake.repository.listLocations).toHaveBeenCalledWith({
      scope: expect.objectContaining({
        isGlobal: false,
        venueIds: [VENUE_A.id, VENUE_B.id],
      }),
      venueId: VENUE_A.id,
      filters: { active: true, kind: 'gate' },
      limit: 2000,
    });
  });

  it('rejects active=false for a non-admin list with 400 VALIDATION_ERROR', async () => {
    const fake = createFakeLocationsRepository();
    const { app, manager } = createLocationRouteTestApp(fake.repository);

    const response = await request(app)
      .get(`/venues/${VENUE_A.id}/locations`)
      .set(authFor(manager))
      .query({ active: 'false' });

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [
        {
          field: 'active',
          message: 'Non-admin users cannot list inactive locations.',
        },
      ],
    });
    expect(fake.repository.listLocations).not.toHaveBeenCalled();
    expectNoStore(response);
  });

  it('passes includeInactive based on the loaded role on get', async () => {
    const fake = createFakeLocationsRepository();
    const { app, admin, manager } = createLocationRouteTestApp(fake.repository);

    const asManager = await request(app)
      .get(`/venues/${VENUE_A.id}/locations/${LOCATION_ID}`)
      .set(authFor(manager));
    expect(asManager.status).toBe(200);
    expect(fake.repository.findLocationById).toHaveBeenLastCalledWith({
      scope: expect.objectContaining({
        isGlobal: false,
        venueIds: [VENUE_A.id, VENUE_B.id],
      }),
      venueId: VENUE_A.id,
      locationId: LOCATION_ID,
      includeInactive: false,
    });

    const asAdmin = await request(app)
      .get(`/venues/${VENUE_A.id}/locations/${LOCATION_ID}`)
      .set(authFor(admin));
    expect(asAdmin.status).toBe(200);
    expect(fake.repository.findLocationById).toHaveBeenLastCalledWith({
      scope: expect.objectContaining({ isGlobal: true }),
      venueId: VENUE_A.id,
      locationId: LOCATION_ID,
      includeInactive: true,
    });
    expectNoStore(asAdmin);
  });

  it('returns 404 for a missing location or venue', async () => {
    const missingLocation = createFakeLocationsRepository();
    missingLocation.state.target = null;
    const locationApp = createLocationRouteTestApp(missingLocation.repository);
    const locationResponse = await request(locationApp.app)
      .get(`/venues/${VENUE_A.id}/locations/${LOCATION_ID}`)
      .set(authFor(locationApp.manager));
    expect(locationResponse.status).toBe(404);
    expect(locationResponse.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expect(locationResponse.body.error.requestId).toEqual(expect.any(String));
    expectNoStore(locationResponse);

    const missingVenue = createFakeLocationsRepository();
    missingVenue.state.venue = null;
    const venueApp = createLocationRouteTestApp(missingVenue.repository);
    const venueResponse = await request(venueApp.app)
      .get(`/venues/${VENUE_A.id}/locations`)
      .set(authFor(venueApp.manager));
    expect(venueResponse.status).toBe(404);
    expect(venueResponse.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expectNoStore(venueResponse);
  });

  it('updates a location as admin and returns the public shape', async () => {
    const fake = createFakeLocationsRepository();
    const { app, admin } = createLocationRouteTestApp(fake.repository);

    const response = await request(app)
      .patch(`/venues/${VENUE_A.id}/locations/${LOCATION_ID}`)
      .set(authFor(admin))
      .send({ name: 'Gate 1 Prime' });

    expect(response.status).toBe(200);
    expect(response.body.location).toMatchObject({
      id: LOCATION_ID,
      name: 'Gate 1 Prime',
      updatedAt: UPDATED_AT.toISOString(),
    });
    expectPublicLocationShape(response.body.location);
    expectNoStore(response);
    expect(fake.repository.updateLocation).toHaveBeenCalledWith(
      {
        scope: expect.objectContaining({ isGlobal: true }),
        venueId: VENUE_A.id,
        locationId: LOCATION_ID,
        changes: { name: 'Gate 1 Prime' },
      },
      expect.any(Object),
    );
    expect(fake.state.audits[0]).toMatchObject({
      action: LOCATION_AUDIT_ACTIONS.UPDATED,
    });
  });

  it('rejects invalid ids, unknown fields, invalid kinds and empty patches', async () => {
    const fake = createFakeLocationsRepository();
    const { app, admin } = createLocationRouteTestApp(fake.repository);
    const privateValue = 'SHOULD_NOT_ECHO';

    const invalidVenue = await request(app)
      .get('/venues/not-a-uuid/locations')
      .set(authFor(admin));
    expect(invalidVenue.status).toBe(400);
    expect(invalidVenue.body.error.code).toBe('VALIDATION_ERROR');
    expectNoStore(invalidVenue);

    const invalidLocation = await request(app)
      .get(`/venues/${VENUE_A.id}/locations/not-a-uuid`)
      .set(authFor(admin));
    expect(invalidLocation.status).toBe(400);
    expect(invalidLocation.body.error.code).toBe('VALIDATION_ERROR');

    const unknown = await request(app)
      .post(`/venues/${VENUE_A.id}/locations`)
      .set(authFor(admin))
      .send({ name: 'Gate 2', kind: 'gate', secret: privateValue });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(unknown.body)).not.toContain(privateValue);
    expectNoStore(unknown);

    const invalidKind = await request(app)
      .post(`/venues/${VENUE_A.id}/locations`)
      .set(authFor(admin))
      .send({ name: 'Gate 2', kind: 'field' });
    expect(invalidKind.status).toBe(400);
    expect(invalidKind.body.error.details).toContainEqual(
      expect.objectContaining({ field: 'kind' }),
    );

    const emptyPatch = await request(app)
      .patch(`/venues/${VENUE_A.id}/locations/${LOCATION_ID}`)
      .set(authFor(admin))
      .send({});
    expect(emptyPatch.status).toBe(400);
    expect(emptyPatch.body.error.code).toBe('VALIDATION_ERROR');
    expect(fake.repository.createLocation).not.toHaveBeenCalled();
    expect(fake.repository.updateLocation).not.toHaveBeenCalled();
  });

  it('rejects invalid list query values', async () => {
    const fake = createFakeLocationsRepository();
    const { app, manager } = createLocationRouteTestApp(fake.repository);

    const invalidActive = await request(app)
      .get(`/venues/${VENUE_A.id}/locations`)
      .set(authFor(manager))
      .query({ active: 'maybe' });
    expect(invalidActive.status).toBe(400);
    expect(invalidActive.body.error.code).toBe('VALIDATION_ERROR');
    expectNoStore(invalidActive);

    const invalidKind = await request(app)
      .get(`/venues/${VENUE_A.id}/locations`)
      .set(authFor(manager))
      .query({ kind: 'field' });
    expect(invalidKind.status).toBe(400);
    expect(invalidKind.body.error.details).toContainEqual(
      expect.objectContaining({ field: 'kind' }),
    );

    expect(fake.repository.listLocations).not.toHaveBeenCalled();
  });
});
