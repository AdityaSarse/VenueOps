import { describe, expect, it, vi } from 'vitest';

import { createVenueScope } from '../src/lib/venueScope.js';
import { VenueNameConflictError } from '../src/modules/venues/venues.repository.js';
import {
  VENUE_AUDIT_ACTIONS,
  createVenuesService,
} from '../src/modules/venues/venues.service.js';

const ACTOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VENUE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_VENUE_ID = '22222222-2222-4222-8222-222222222222';
const THIRD_VENUE_ID = '33333333-3333-4333-8333-333333333333';
const IP = '127.0.0.1';
const CREATED_AT = new Date('2026-12-15T10:00:00.000Z');
const UPDATED_AT = new Date('2026-12-15T10:05:00.000Z');

const ADMIN_SCOPE = createVenueScope({ role: 'admin' });
const MANAGER_SCOPE = createVenueScope({ role: 'manager', venueIds: [VENUE_ID] });

function makeVenue(overrides = {}) {
  return {
    id: VENUE_ID,
    name: 'Stadium Alpha',
    address: '1 Alpha Way',
    timezone: 'Asia/Kolkata',
    isActive: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

function createFakeRepository() {
  const client = { name: 'transaction-client' };
  const state = {
    duplicateNameId: null,
    createdVenue: null,
    createVenueError: null,
    listRows: [],
    findByIdResult: makeVenue(),
    findForUpdateResult: makeVenue(),
    updatedVenue: null,
    updateVenueError: null,
    audits: [],
  };

  const repository = {
    withTransaction: vi.fn(async (fn) => fn(client)),
    findVenueByName: vi.fn(async () => state.duplicateNameId),
    createVenue: vi.fn(async (input) => {
      if (state.createVenueError) {
        throw state.createVenueError;
      }
      state.createdVenue = makeVenue(input);
      return state.createdVenue;
    }),
    listVenues: vi.fn(async () => state.listRows),
    findVenueById: vi.fn(async () => state.findByIdResult),
    findVenueForUpdate: vi.fn(async () => state.findForUpdateResult),
    updateVenue: vi.fn(async (_venueId, changes) => {
      if (state.updateVenueError) {
        throw state.updateVenueError;
      }
      state.updatedVenue = {
        ...state.findForUpdateResult,
        ...changes,
        updatedAt: UPDATED_AT,
      };
      return state.updatedVenue;
    }),
    insertAuditLog: vi.fn(async (entry) => {
      state.audits.push(entry);
      return 'audit-1';
    }),
  };

  return { repository, state, client };
}

describe('venues service', () => {
  it('rejects a duplicate name before opening a transaction', async () => {
    const { repository, state } = createFakeRepository();
    state.duplicateNameId = OTHER_VENUE_ID;
    const service = createVenuesService({ repository });

    await expect(
      service.createVenue({
        actorId: ACTOR_ID,
        input: {
          name: 'Stadium Alpha',
          address: '1 Alpha Way',
          timezone: 'Asia/Kolkata',
          isActive: true,
        },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'NAME_TAKEN' });

    expect(repository.findVenueByName).toHaveBeenCalledWith('Stadium Alpha');
    expect(repository.withTransaction).not.toHaveBeenCalled();
  });

  it('creates a venue, normalizes a blank address, and audits in the transaction', async () => {
    const { repository, state, client } = createFakeRepository();
    const service = createVenuesService({ repository });

    const venue = await service.createVenue({
      actorId: ACTOR_ID,
      input: {
        name: '  Stadium Alpha  ',
        address: '   ',
        timezone: '  Asia/Kolkata  ',
        isActive: true,
      },
      ip: IP,
    });

    expect(venue).toEqual(makeVenue({ address: null }));
    expect(repository.createVenue).toHaveBeenCalledWith(
      {
        name: 'Stadium Alpha',
        address: null,
        timezone: 'Asia/Kolkata',
        isActive: true,
      },
      client,
    );
    expect(repository.insertAuditLog).toHaveBeenCalledWith(
      {
        actorId: ACTOR_ID,
        action: VENUE_AUDIT_ACTIONS.CREATED,
        entityType: 'venue',
        entityId: VENUE_ID,
        details: {
          changedFields: ['name', 'address', 'timezone', 'isActive'],
          before: null,
          after: {
            name: 'Stadium Alpha',
            address: null,
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
        },
        ip: IP,
      },
      client,
    );
    expect(state.audits).toHaveLength(1);
  });

  it('maps a database name conflict to 409 NAME_TAKEN', async () => {
    const { repository, state } = createFakeRepository();
    state.createVenueError = new VenueNameConflictError();
    const service = createVenuesService({ repository });

    await expect(
      service.createVenue({
        actorId: ACTOR_ID,
        input: {
          name: 'Stadium Alpha',
          timezone: 'Asia/Kolkata',
          isActive: true,
        },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'NAME_TAKEN' });
  });

  it('rejects active=false for a non-admin before querying', async () => {
    const { repository } = createFakeRepository();
    const service = createVenuesService({ repository });

    await expect(
      service.listVenues({
        scope: MANAGER_SCOPE,
        query: { active: false, limit: 50 },
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: [
        {
          field: 'active',
          message: 'Non-admin users cannot list inactive venues.',
        },
      ],
    });

    expect(repository.listVenues).not.toHaveBeenCalled();
  });

  it('forces active-only filtering for non-admins and paginates with a cursor', async () => {
    const { repository, state } = createFakeRepository();
    state.listRows = [
      makeVenue(),
      makeVenue({
        id: OTHER_VENUE_ID,
        name: 'Beta Hall',
        createdAt: new Date('2026-12-14T10:00:00.000Z'),
      }),
      makeVenue({
        id: THIRD_VENUE_ID,
        name: 'Gamma Field',
        createdAt: new Date('2026-12-13T10:00:00.000Z'),
      }),
    ];
    const service = createVenuesService({ repository });

    const result = await service.listVenues({
      scope: MANAGER_SCOPE,
      query: { limit: 2 },
    });

    expect(repository.listVenues).toHaveBeenCalledWith(
      {
        scope: MANAGER_SCOPE,
        filters: { active: true, search: undefined },
        cursor: null,
        limit: 2,
      },
    );
    expect(result.data).toHaveLength(2);
    expect(result.nextCursor).toEqual(expect.any(String));
    expect(
      JSON.parse(Buffer.from(result.nextCursor, 'base64url').toString('utf8')),
    ).toEqual({
      createdAt: '2026-12-14T10:00:00.000Z',
      id: OTHER_VENUE_ID,
    });
  });

  it('does not force an active filter for admin lists', async () => {
    const { repository } = createFakeRepository();
    const service = createVenuesService({ repository });

    await service.listVenues({
      scope: ADMIN_SCOPE,
      query: { limit: 50 },
    });

    expect(repository.listVenues).toHaveBeenCalledWith(
      {
        scope: ADMIN_SCOPE,
        filters: { active: undefined, search: undefined },
        cursor: null,
        limit: 50,
      },
    );
  });

  it('rejects an invalid cursor', async () => {
    const { repository } = createFakeRepository();
    const service = createVenuesService({ repository });

    await expect(
      service.listVenues({
        scope: MANAGER_SCOPE,
        query: { cursor: 'not-a-cursor', limit: 50 },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_CURSOR' });
  });

  it('returns 404 for a missing or out-of-scope venue', async () => {
    const { repository, state } = createFakeRepository();
    state.findByIdResult = null;
    const service = createVenuesService({ repository });

    await expect(
      service.getVenue({ scope: MANAGER_SCOPE, venueId: VENUE_ID }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('returns the public venue shape', async () => {
    const { repository } = createFakeRepository();
    const service = createVenuesService({ repository });

    await expect(
      service.getVenue({ scope: ADMIN_SCOPE, venueId: VENUE_ID }),
    ).resolves.toEqual(makeVenue());
  });

  it('returns 404 when the scoped update target is missing', async () => {
    const { repository, state, client } = createFakeRepository();
    state.findForUpdateResult = null;
    const service = createVenuesService({ repository });

    await expect(
      service.updateVenue({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        input: { name: 'New Name' },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    expect(repository.findVenueForUpdate).toHaveBeenCalledWith(
      { scope: ADMIN_SCOPE, venueId: VENUE_ID },
      client,
    );
  });

  it('rejects a duplicate name on update while excluding the current venue', async () => {
    const { repository, state, client } = createFakeRepository();
    state.duplicateNameId = OTHER_VENUE_ID;
    const service = createVenuesService({ repository });

    await expect(
      service.updateVenue({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        input: { name: 'Beta Hall' },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'NAME_TAKEN' });

    expect(repository.findVenueByName).toHaveBeenCalledWith('Beta Hall', {
      excludeId: VENUE_ID,
      db: client,
    });
    expect(repository.updateVenue).not.toHaveBeenCalled();
    expect(repository.insertAuditLog).not.toHaveBeenCalled();
  });

  it('updates changed fields and writes before/after audit details', async () => {
    const { repository, state, client } = createFakeRepository();
    const service = createVenuesService({ repository });

    const venue = await service.updateVenue({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      input: {
        name: 'Stadium Prime',
        address: null,
        timezone: 'UTC',
        isActive: false,
      },
      ip: IP,
    });

    expect(venue).toMatchObject({
      name: 'Stadium Prime',
      address: null,
      timezone: 'UTC',
      isActive: false,
      updatedAt: UPDATED_AT,
    });
    expect(repository.updateVenue).toHaveBeenCalledWith(
      VENUE_ID,
      {
        name: 'Stadium Prime',
        address: null,
        timezone: 'UTC',
        isActive: false,
      },
      client,
    );
    expect(state.audits).toEqual([
      {
        actorId: ACTOR_ID,
        action: VENUE_AUDIT_ACTIONS.UPDATED,
        entityType: 'venue',
        entityId: VENUE_ID,
        details: {
          changedFields: ['name', 'address', 'timezone', 'isActive'],
          before: {
            name: 'Stadium Alpha',
            address: '1 Alpha Way',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
          after: {
            name: 'Stadium Prime',
            address: null,
            timezone: 'UTC',
            isActive: false,
          },
        },
        ip: IP,
      },
    ]);
  });

  it('returns the current venue without an audit row when nothing changes', async () => {
    const { repository } = createFakeRepository();
    const service = createVenuesService({ repository });

    const venue = await service.updateVenue({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      input: {
        name: 'Stadium Alpha',
        address: '1 Alpha Way',
        timezone: 'Asia/Kolkata',
        isActive: true,
      },
      ip: IP,
    });

    expect(venue).toEqual(makeVenue());
    expect(repository.updateVenue).not.toHaveBeenCalled();
    expect(repository.insertAuditLog).not.toHaveBeenCalled();
  });
});
