import { describe, expect, it, vi } from 'vitest';

import { createVenueScope } from '../src/lib/venueScope.js';
import { LocationNameConflictError } from '../src/modules/locations/locations.repository.js';
import {
  LOCATION_AUDIT_ACTIONS,
  LOCATION_LIST_CAP,
  createLocationsService,
} from '../src/modules/locations/locations.service.js';

const ACTOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VENUE_ID = '11111111-1111-4111-8111-111111111111';
const LOCATION_ID = '22222222-2222-4222-8222-222222222222';
const PARENT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_LOCATION_ID = '44444444-4444-4444-8444-444444444444';
const IP = '127.0.0.1';
const CREATED_AT = new Date('2026-12-15T10:00:00.000Z');
const UPDATED_AT = new Date('2026-12-15T10:05:00.000Z');

const ADMIN_SCOPE = createVenueScope({ role: 'admin' });
const MANAGER_SCOPE = createVenueScope({ role: 'manager', venueIds: [VENUE_ID] });

function makeLocation(overrides = {}) {
  return {
    id: LOCATION_ID,
    venueId: VENUE_ID,
    parentId: null,
    name: 'Gate 1',
    kind: 'gate',
    isActive: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

function createFakeRepository() {
  const client = { name: 'transaction-client' };
  const state = {
    venue: { id: VENUE_ID, isActive: true },
    target: makeLocation(),
    parent: makeLocation({
      id: PARENT_ID,
      name: 'Parent Area',
      kind: 'area',
    }),
    listRows: [],
    parentDepth: 1,
    subtreeHeight: 0,
    inSubtree: false,
    deactivateCount: 0,
    createError: null,
    updateError: null,
    created: null,
    updated: null,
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
      async ({ scope: _scope, venueId, parentId, name, kind, isActive }) => {
        if (state.createError) {
          throw state.createError;
        }
        state.created = makeLocation({
          venueId,
          parentId,
          name,
          kind,
          isActive,
        });
        return state.created;
      },
    ),
    updateLocation: vi.fn(async ({ scope: _scope, changes }) => {
      if (state.updateError) {
        throw state.updateError;
      }
      state.updated = {
        ...state.target,
        ...changes,
        updatedAt: UPDATED_AT,
      };
      return state.updated;
    }),
    deactivateSubtree: vi.fn(async () => state.deactivateCount),
    insertAuditLog: vi.fn(async (entry) => {
      state.audits.push(entry);
      return 'audit-1';
    }),
  };

  return { repository, state, client };
}

describe('locations service', () => {
  it('creates a root location and audits in the transaction', async () => {
    const { repository, state, client } = createFakeRepository();
    const service = createLocationsService({ repository });

    const location = await service.createLocation({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      input: {
        name: '  Gate 1  ',
        kind: 'gate',
        parentId: null,
        isActive: true,
      },
      ip: IP,
    });

    expect(location).toEqual(makeLocation());
    expect(repository.lockVenueTree).toHaveBeenCalledWith(
      { scope: ADMIN_SCOPE, venueId: VENUE_ID },
      client,
    );
    expect(repository.findVenueForLocationWrite).toHaveBeenCalledWith(
      { scope: ADMIN_SCOPE, venueId: VENUE_ID },
      client,
    );
    expect(repository.findParentForWrite).not.toHaveBeenCalled();
    expect(repository.createLocation).toHaveBeenCalledWith(
      {
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        parentId: null,
        name: 'Gate 1',
        kind: 'gate',
        isActive: true,
      },
      client,
    );
    expect(repository.lockVenueTree.mock.invocationCallOrder[0]).toBeLessThan(
      repository.findVenueForLocationWrite.mock.invocationCallOrder[0],
    );
    expect(state.audits).toEqual([
      {
        actorId: ACTOR_ID,
        action: LOCATION_AUDIT_ACTIONS.CREATED,
        entityType: 'location',
        entityId: LOCATION_ID,
        details: {
          changedFields: ['name', 'kind', 'parentId', 'isActive'],
          before: null,
          after: {
            name: 'Gate 1',
            kind: 'gate',
            parentId: null,
            isActive: true,
          },
        },
        ip: IP,
      },
    ]);
  });

  it('creates a child under an active parent at depth four', async () => {
    const { repository } = createFakeRepository();
    repository.getParentDepth = vi.fn(async () => 3);
    const service = createLocationsService({ repository });

    const location = await service.createLocation({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      input: {
        name: 'Child Gate',
        kind: 'gate',
        parentId: PARENT_ID,
      },
      ip: IP,
    });

    expect(location).toMatchObject({
      parentId: PARENT_ID,
      name: 'Child Gate',
    });
    expect(repository.findParentForWrite).toHaveBeenCalledWith(
      { scope: ADMIN_SCOPE, venueId: VENUE_ID, parentId: PARENT_ID },
      expect.any(Object),
    );
    expect(repository.getParentDepth).toHaveBeenCalledWith(
      { scope: ADMIN_SCOPE, venueId: VENUE_ID, locationId: PARENT_ID },
      expect.any(Object),
    );
  });

  it('rejects creation in an inactive venue', async () => {
    const { repository, state } = createFakeRepository();
    state.venue = { id: VENUE_ID, isActive: false };
    const service = createLocationsService({ repository });

    await expect(
      service.createLocation({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        input: { name: 'Gate 1', kind: 'gate' },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'VENUE_INACTIVE' });

    expect(repository.createLocation).not.toHaveBeenCalled();
    expect(state.audits).toHaveLength(0);
  });

  it('rejects creation under an inactive parent', async () => {
    const { repository, state } = createFakeRepository();
    state.parent = makeLocation({
      id: PARENT_ID,
      name: 'Parent Area',
      kind: 'area',
      isActive: false,
    });
    const service = createLocationsService({ repository });

    await expect(
      service.createLocation({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        input: { name: 'Child Gate', kind: 'gate', parentId: PARENT_ID },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'PARENT_INACTIVE' });

    expect(repository.getParentDepth).not.toHaveBeenCalled();
    expect(repository.createLocation).not.toHaveBeenCalled();
  });

  it('rejects creation beyond level four', async () => {
    const { repository } = createFakeRepository();
    repository.getParentDepth = vi.fn(async () => 4);
    const service = createLocationsService({ repository });

    await expect(
      service.createLocation({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        input: { name: 'Fifth Level', kind: 'room', parentId: PARENT_ID },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'MAX_DEPTH_EXCEEDED' });

    expect(repository.createLocation).not.toHaveBeenCalled();
  });

  it('maps a database name conflict to 409 NAME_TAKEN on create', async () => {
    const { repository, state } = createFakeRepository();
    state.createError = new LocationNameConflictError();
    const service = createLocationsService({ repository });

    await expect(
      service.createLocation({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        input: { name: 'Gate 1', kind: 'gate' },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'NAME_TAKEN' });
  });

  it('rejects active=false for a non-admin list before reading the venue', async () => {
    const { repository } = createFakeRepository();
    const service = createLocationsService({ repository });

    await expect(
      service.listLocations({
        scope: MANAGER_SCOPE,
        venueId: VENUE_ID,
        query: { active: false },
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: [
        {
          field: 'active',
          message: 'Non-admin users cannot list inactive locations.',
        },
      ],
    });

    expect(repository.findVenueForLocationRead).not.toHaveBeenCalled();
    expect(repository.listLocations).not.toHaveBeenCalled();
  });

  it('returns the first 2000 locations with hasMore when exceeded', async () => {
    const { repository, state } = createFakeRepository();
    state.listRows = Array.from({ length: LOCATION_LIST_CAP + 1 }, (_, index) =>
      makeLocation({
        id: `location-${index + 1}`,
        name: `Location ${String(index + 1).padStart(4, '0')}`,
      }),
    );
    const service = createLocationsService({ repository });

    const result = await service.listLocations({
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      query: {},
    });

    expect(repository.listLocations).toHaveBeenCalledWith({
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      filters: { active: true, kind: undefined },
      limit: LOCATION_LIST_CAP,
    });
    expect(result.data).toHaveLength(LOCATION_LIST_CAP);
    expect(result.hasMore).toBe(true);
  });

  it('reports hasMore=false at exactly the cap and honors admin active=false', async () => {
    const { repository, state } = createFakeRepository();
    state.listRows = Array.from({ length: LOCATION_LIST_CAP }, (_, index) =>
      makeLocation({
        id: `location-${index + 1}`,
        name: `Location ${String(index + 1).padStart(4, '0')}`,
      }),
    );
    const service = createLocationsService({ repository });

    const atCap = await service.listLocations({
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      query: {},
    });
    expect(atCap.data).toHaveLength(LOCATION_LIST_CAP);
    expect(atCap.hasMore).toBe(false);

    await service.listLocations({
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      query: { active: false, kind: 'gate' },
    });
    expect(repository.listLocations).toHaveBeenLastCalledWith({
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      filters: { active: false, kind: 'gate' },
      limit: LOCATION_LIST_CAP,
    });
  });

  it('returns 404 when the venue is missing or out of scope', async () => {
    const { repository, state } = createFakeRepository();
    state.venue = null;
    const service = createLocationsService({ repository });

    await expect(
      service.listLocations({
        scope: MANAGER_SCOPE,
        venueId: VENUE_ID,
        query: {},
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    expect(repository.listLocations).not.toHaveBeenCalled();
  });

  it('passes includeInactive only for global scope on get', async () => {
    const { repository } = createFakeRepository();
    const service = createLocationsService({ repository });

    await service.getLocation({
      scope: MANAGER_SCOPE,
      venueId: VENUE_ID,
      locationId: LOCATION_ID,
    });
    expect(repository.findLocationById).toHaveBeenLastCalledWith(
      {
        scope: MANAGER_SCOPE,
        venueId: VENUE_ID,
        locationId: LOCATION_ID,
        includeInactive: false,
      },
    );

    await service.getLocation({
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      locationId: LOCATION_ID,
    });
    expect(repository.findLocationById).toHaveBeenLastCalledWith(
      {
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        locationId: LOCATION_ID,
        includeInactive: true,
      },
    );
  });

  it('returns 404 for a missing location', async () => {
    const { repository, state } = createFakeRepository();
    state.target = null;
    const service = createLocationsService({ repository });

    await expect(
      service.getLocation({
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        locationId: LOCATION_ID,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('rejects a move into its own subtree after the advisory and target locks', async () => {
    const { repository, state } = createFakeRepository();
    state.inSubtree = true;
    const service = createLocationsService({ repository });

    await expect(
      service.updateLocation({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        locationId: LOCATION_ID,
        input: { parentId: OTHER_LOCATION_ID },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'CYCLE_NOT_ALLOWED' });

    expect(repository.lockVenueTree.mock.invocationCallOrder[0]).toBeLessThan(
      repository.findLocationForUpdate.mock.invocationCallOrder[0],
    );
    expect(repository.findLocationForUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      repository.isInSubtree.mock.invocationCallOrder[0],
    );
    expect(repository.updateLocation).not.toHaveBeenCalled();
    expect(state.audits).toHaveLength(0);
  });

  it('rejects a move that would exceed level four with the subtree height', async () => {
    const { repository, state } = createFakeRepository();
    state.parentDepth = 2;
    state.subtreeHeight = 2;
    const service = createLocationsService({ repository });

    await expect(
      service.updateLocation({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        locationId: LOCATION_ID,
        input: { parentId: OTHER_LOCATION_ID },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'MAX_DEPTH_EXCEEDED' });

    expect(repository.getSubtreeHeight).toHaveBeenCalledWith(
      { scope: ADMIN_SCOPE, venueId: VENUE_ID, locationId: LOCATION_ID },
      expect.any(Object),
    );
    expect(repository.updateLocation).not.toHaveBeenCalled();
  });

  it('moves a subtree when the resulting depth fits and audits a move', async () => {
    const { repository, state } = createFakeRepository();
    state.parent = makeLocation({
      id: OTHER_LOCATION_ID,
      name: 'Other Area',
      kind: 'area',
    });
    state.parentDepth = 1;
    state.subtreeHeight = 2;
    const service = createLocationsService({ repository });

    const location = await service.updateLocation({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      locationId: LOCATION_ID,
      input: { parentId: OTHER_LOCATION_ID },
      ip: IP,
    });

    expect(location).toMatchObject({ parentId: OTHER_LOCATION_ID });
    expect(repository.updateLocation).toHaveBeenCalledWith(
      {
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        locationId: LOCATION_ID,
        changes: { parentId: OTHER_LOCATION_ID },
      },
      expect.any(Object),
    );
    expect(state.audits).toEqual([
      {
        actorId: ACTOR_ID,
        action: LOCATION_AUDIT_ACTIONS.MOVED,
        entityType: 'location',
        entityId: LOCATION_ID,
        details: {
          changedFields: ['parentId'],
          before: {
            name: 'Gate 1',
            kind: 'gate',
            parentId: null,
            isActive: true,
          },
          after: {
            name: 'Gate 1',
            kind: 'gate',
            parentId: OTHER_LOCATION_ID,
            isActive: true,
          },
        },
        ip: IP,
      },
    ]);
  });

  it('rejects reactivation when the current parent is inactive', async () => {
    const { repository, state } = createFakeRepository();
    state.target = makeLocation({ parentId: PARENT_ID, isActive: false });
    state.parent = makeLocation({
      id: PARENT_ID,
      name: 'Parent Area',
      kind: 'area',
      isActive: false,
    });
    const service = createLocationsService({ repository });

    await expect(
      service.updateLocation({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        locationId: LOCATION_ID,
        input: { isActive: true },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'PARENT_INACTIVE' });

    expect(repository.findParentForWrite).toHaveBeenCalledWith(
      { scope: ADMIN_SCOPE, venueId: VENUE_ID, parentId: PARENT_ID },
      expect.any(Object),
    );
    expect(repository.updateLocation).not.toHaveBeenCalled();
  });

  it('reactivates with the lifecycle audit precedence over kind', async () => {
    const { repository, state } = createFakeRepository();
    state.target = makeLocation({ parentId: PARENT_ID, isActive: false });
    const service = createLocationsService({ repository });

    const location = await service.updateLocation({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      locationId: LOCATION_ID,
      input: { kind: 'stand', isActive: true },
      ip: IP,
    });

    expect(location).toMatchObject({ kind: 'stand', isActive: true });
    expect(state.audits[0]).toMatchObject({
      action: LOCATION_AUDIT_ACTIONS.REACTIVATED,
      details: {
        changedFields: ['kind', 'isActive'],
        before: { kind: 'gate', isActive: false },
        after: { kind: 'stand', isActive: true },
      },
    });
  });

  it('deactivates with the lifecycle audit precedence over rename and records cascade count', async () => {
    const { repository, state } = createFakeRepository();
    state.deactivateCount = 2;
    const service = createLocationsService({ repository });

    const location = await service.updateLocation({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      locationId: LOCATION_ID,
      input: { name: 'Gate 1 Prime', isActive: false },
      ip: IP,
    });

    expect(location).toMatchObject({ name: 'Gate 1 Prime', isActive: false });
    expect(repository.deactivateSubtree).toHaveBeenCalledWith(
      { scope: ADMIN_SCOPE, venueId: VENUE_ID, locationId: LOCATION_ID },
      expect.any(Object),
    );
    expect(state.audits[0]).toMatchObject({
      action: LOCATION_AUDIT_ACTIONS.DEACTIVATED,
      details: {
        changedFields: ['name', 'isActive'],
        before: { name: 'Gate 1', isActive: true },
        after: { name: 'Gate 1 Prime', isActive: false },
        cascadeCount: 3,
      },
    });
  });

  it('uses move audit precedence when the same patch also deactivates', async () => {
    const { repository, state } = createFakeRepository();
    state.parent = makeLocation({
      id: OTHER_LOCATION_ID,
      name: 'Other Area',
      kind: 'area',
    });
    state.parentDepth = 1;
    state.subtreeHeight = 1;
    state.deactivateCount = 1;
    const service = createLocationsService({ repository });

    await service.updateLocation({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      locationId: LOCATION_ID,
      input: { parentId: OTHER_LOCATION_ID, isActive: false },
      ip: IP,
    });

    expect(state.audits[0]).toMatchObject({
      action: LOCATION_AUDIT_ACTIONS.MOVED,
      details: {
        changedFields: ['parentId', 'isActive'],
        before: { parentId: null, isActive: true },
        after: { parentId: OTHER_LOCATION_ID, isActive: false },
        cascadeCount: 2,
      },
    });
  });

  it('returns the target without an audit row when nothing changes', async () => {
    const { repository, state } = createFakeRepository();
    const service = createLocationsService({ repository });

    const location = await service.updateLocation({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      locationId: LOCATION_ID,
      input: {
        name: 'Gate 1',
        kind: 'gate',
        parentId: null,
        isActive: true,
      },
      ip: IP,
    });

    expect(location).toEqual(makeLocation());
    expect(repository.updateLocation).not.toHaveBeenCalled();
    expect(repository.deactivateSubtree).not.toHaveBeenCalled();
    expect(state.audits).toHaveLength(0);
  });

  it('maps a database name conflict to 409 NAME_TAKEN on update', async () => {
    const { repository, state } = createFakeRepository();
    state.updateError = new LocationNameConflictError();
    const service = createLocationsService({ repository });

    await expect(
      service.updateLocation({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        locationId: LOCATION_ID,
        input: { name: 'Gate 2' },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'NAME_TAKEN' });
  });

  it('returns 404 when the update target is missing', async () => {
    const { repository, state } = createFakeRepository();
    state.target = null;
    const service = createLocationsService({ repository });

    await expect(
      service.updateLocation({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        locationId: LOCATION_ID,
        input: { name: 'Gate 2' },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    expect(repository.findParentForWrite).not.toHaveBeenCalled();
    expect(repository.updateLocation).not.toHaveBeenCalled();
  });
});
