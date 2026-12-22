import { describe, expect, it, vi } from 'vitest';

import {
  INCIDENT_AUDIT_ACTIONS,
  createIncidentsService,
} from '../src/modules/incidents/incidents.service.js';

const ACTOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VENUE_ID = '11111111-1111-4111-8111-111111111111';
const LOCATION_ID = '22222222-2222-4222-8222-222222222222';
const INCIDENT_ID = '33333333-3333-4333-8333-333333333333';
const TEAM_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_USER_ID = '55555555-5555-4555-8555-555555555555';
const IP = '127.0.0.1';
const IDEMPOTENCY_KEY = 'key-12345678';
const CREATED_AT = new Date('2026-12-15T10:00:00.000Z');
const UPDATED_AT = new Date('2026-12-15T10:05:00.000Z');

const SCOPE = Object.freeze({
  isGlobal: false,
  venueIds: [VENUE_ID],
});

function makeIncident(overrides = {}) {
  return {
    id: INCIDENT_ID,
    venueId: VENUE_ID,
    locationId: LOCATION_ID,
    type: 'fire_safety',
    severity: 'high',
    status: 'reported',
    title: 'Smoke near gate',
    description: 'Smoke reported near gate 4.',
    reporterId: ACTOR_ID,
    assignedTeamId: null,
    assignedUserId: null,
    idempotencyKey: IDEMPOTENCY_KEY,
    resolutionNote: null,
    statusReason: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    resolvedAt: null,
    closedAt: null,
    cancelledAt: null,
    ...overrides,
  };
}

function toPublicIncident(incident) {
  const { idempotencyKey, ...publicIncident } = incident;
  void idempotencyKey;
  return publicIncident;
}

function makeCreateInput(overrides = {}) {
  return {
    locationId: LOCATION_ID,
    type: 'fire_safety',
    severity: 'high',
    title: '  Smoke near gate  ',
    description: '  Smoke reported near gate 4.  ',
    ...overrides,
  };
}

function createFakeRepository() {
  const client = { name: 'transaction-client' };
  const state = {
    venue: { id: VENUE_ID, isActive: true },
    location: { id: LOCATION_ID, isActive: true },
    existing: null,
    createdResult: {
      incident: makeIncident(),
      inserted: true,
    },
    team: { id: TEAM_ID, isActive: true },
    member: { userId: ACTOR_ID },
    lockedIncident: makeIncident(),
    visibleIncident: null,
    updatedIncident: null,
    statusUpdated: null,
    comment: {
      id: 1,
      incidentId: INCIDENT_ID,
      authorId: ACTOR_ID,
      body: 'Note',
      createdAt: CREATED_AT,
    },
    audits: [],
    listRows: [],
    comments: [],
    timeline: [],
  };

  const repository = {
    withTransaction: vi.fn(async (fn) => fn(client)),
    findVenueForIncidentRead: vi.fn(async () => state.venue),
    findVenueForIncidentWrite: vi.fn(async () => state.venue),
    findLocationForIncidentCreate: vi.fn(async () => state.location),
    findIncidentById: vi.fn(async () => state.visibleIncident),
    lockIncidentForWrite: vi.fn(async () => state.lockedIncident),
    listIncidents: vi.fn(async () => state.listRows),
    findIncidentByIdempotencyKey: vi.fn(async () => state.existing),
    createIncidentIdempotent: vi.fn(async () => state.createdResult),
    updateIncident: vi.fn(async ({ changes }) => {
      const updated = makeIncident({
        ...state.lockedIncident,
        ...changes,
        updatedAt: UPDATED_AT,
      });
      state.updatedIncident = updated;
      return updated;
    }),
    updateIncidentStatus: vi.fn(async ({ changes }) => {
      const updated = makeIncident({
        ...state.lockedIncident,
        ...changes,
        updatedAt: UPDATED_AT,
      });
      state.statusUpdated = updated;
      return updated;
    }),
    findTeamForAssignment: vi.fn(async () => state.team),
    findTeamMemberForAssignment: vi.fn(async () => state.member),
    insertComment: vi.fn(async () => state.comment),
    listComments: vi.fn(async () => state.comments),
    listTimeline: vi.fn(async () => state.timeline),
    insertAuditLog: vi.fn(async (entry) => {
      state.audits.push(entry);
      return 'audit-1';
    }),
  };

  return { repository, state, client };
}

function transitionArgs({
  actorRole = 'admin',
  input,
} = {}) {
  return {
    actorId: ACTOR_ID,
    actorRole,
    scope: SCOPE,
    venueId: VENUE_ID,
    incidentId: INCIDENT_ID,
    input,
    ip: IP,
  };
}

function updateArgs({
  actorRole = 'reporter',
  input,
} = {}) {
  return {
    actorId: ACTOR_ID,
    actorRole,
    scope: SCOPE,
    venueId: VENUE_ID,
    incidentId: INCIDENT_ID,
    input,
    ip: IP,
  };
}

function createArgs({
  idempotencyKey = IDEMPOTENCY_KEY,
  input = makeCreateInput(),
} = {}) {
  return {
    actorId: ACTOR_ID,
    scope: SCOPE,
    venueId: VENUE_ID,
    idempotencyKey,
    input,
    ip: IP,
  };
}

describe('incidents service', () => {
  describe('createIncident idempotency', () => {
    it('requires a non-blank idempotency key', async () => {
      const { repository } = createFakeRepository();
      const service = createIncidentsService({ repository });

      for (const idempotencyKey of [undefined, '', '   ']) {
        await expect(
          service.createIncident({
            ...createArgs(),
            idempotencyKey,
          }),
        ).rejects.toMatchObject({
          status: 400,
          code: 'IDEMPOTENCY_KEY_REQUIRED',
        });
      }

      expect(repository.withTransaction).not.toHaveBeenCalled();
    });

    it('rejects keys under 8 or over 128 characters', async () => {
      const { repository } = createFakeRepository();
      const service = createIncidentsService({ repository });

      for (const idempotencyKey of ['short', 'x'.repeat(129)]) {
        await expect(
          service.createIncident(createArgs({ idempotencyKey })),
        ).rejects.toMatchObject({
          status: 400,
          code: 'VALIDATION_ERROR',
        });
      }

      expect(repository.withTransaction).not.toHaveBeenCalled();
    });

    it('returns the original with replayed true for the same normalized body', async () => {
      const { repository, state, client } = createFakeRepository();
      state.existing = makeIncident();
      const service = createIncidentsService({ repository });

      const result = await service.createIncident(createArgs());

      expect(result).toEqual({
        incident: toPublicIncident(state.existing),
        replayed: true,
      });
      expect(repository.findIncidentByIdempotencyKey).toHaveBeenCalledWith(
        {
          scope: SCOPE,
          venueId: VENUE_ID,
          reporterId: ACTOR_ID,
          idempotencyKey: IDEMPOTENCY_KEY,
        },
        client,
      );
      expect(repository.findVenueForIncidentWrite).not.toHaveBeenCalled();
      expect(repository.findLocationForIncidentCreate).not.toHaveBeenCalled();
      expect(repository.createIncidentIdempotent).not.toHaveBeenCalled();
      expect(repository.insertAuditLog).not.toHaveBeenCalled();
    });

    it('returns 409 IDEMPOTENCY_CONFLICT for the same key and a different body', async () => {
      const { repository, state } = createFakeRepository();
      state.existing = makeIncident({ title: 'Different title' });
      const service = createIncidentsService({ repository });

      await expect(
        service.createIncident(createArgs()),
      ).rejects.toMatchObject({
        status: 409,
        code: 'IDEMPOTENCY_CONFLICT',
      });

      expect(repository.createIncidentIdempotent).not.toHaveBeenCalled();
      expect(state.audits).toHaveLength(0);
    });

    it('replays the original incident when the venue is now inactive', async () => {
      const { repository, state } = createFakeRepository();
      state.existing = makeIncident();
      state.venue = { id: VENUE_ID, isActive: false };
      const service = createIncidentsService({ repository });

      const result = await service.createIncident(createArgs());

      expect(result).toEqual({
        incident: toPublicIncident(state.existing),
        replayed: true,
      });
      expect(repository.findVenueForIncidentWrite).not.toHaveBeenCalled();
      expect(repository.createIncidentIdempotent).not.toHaveBeenCalled();
      expect(state.audits).toHaveLength(0);
    });

    it('replays the original incident when the location is now inactive', async () => {
      const { repository, state } = createFakeRepository();
      state.existing = makeIncident();
      state.location = { id: LOCATION_ID, isActive: false };
      const service = createIncidentsService({ repository });

      const result = await service.createIncident(createArgs());

      expect(result).toEqual({
        incident: toPublicIncident(state.existing),
        replayed: true,
      });
      expect(repository.findLocationForIncidentCreate).not.toHaveBeenCalled();
      expect(repository.createIncidentIdempotent).not.toHaveBeenCalled();
      expect(state.audits).toHaveLength(0);
    });

    it('returns 409 IDEMPOTENCY_CONFLICT with no incident data for cross-venue reuse', async () => {
      const { repository, state } = createFakeRepository();
      state.createdResult = { incident: null, inserted: false };
      const service = createIncidentsService({ repository });

      const error = await service.createIncident(createArgs()).catch((err) => err);

      expect(error).toMatchObject({
        status: 409,
        code: 'IDEMPOTENCY_CONFLICT',
      });
      expect(error).not.toHaveProperty('incident');
      expect(repository.insertAuditLog).not.toHaveBeenCalled();
      expect(state.audits).toHaveLength(0);
    });

    it('writes exactly one incident.created audit row for a new insert', async () => {
      const { repository, state } = createFakeRepository();
      const created = makeIncident();
      state.createdResult = { incident: created, inserted: true };
      const service = createIncidentsService({ repository });

      const result = await service.createIncident(createArgs());

      expect(result).toEqual({
        incident: toPublicIncident(created),
        replayed: false,
      });
      expect(repository.insertAuditLog).toHaveBeenCalledTimes(1);
      expect(state.audits).toEqual([
        {
          actorId: ACTOR_ID,
          action: INCIDENT_AUDIT_ACTIONS.CREATED,
          entityType: 'incident',
          entityId: INCIDENT_ID,
          details: {
            changedFields: ['locationId', 'type', 'severity', 'status'],
            before: null,
            after: {
              locationId: LOCATION_ID,
              type: 'fire_safety',
              severity: 'high',
              status: 'reported',
              assignedTeamId: null,
              assignedUserId: null,
            },
          },
          ip: IP,
        },
      ]);
    });
  });

  describe('transitionIncident', () => {
    it('returns 400 VALIDATION_ERROR when cancelling without a reason', async () => {
      const { repository, state } = createFakeRepository();
      state.lockedIncident = makeIncident({ status: 'reported' });
      state.visibleIncident = state.lockedIncident;
      const service = createIncidentsService({ repository });

      await expect(
        service.transitionIncident(
          transitionArgs({ input: { to: 'cancelled' } }),
        ),
      ).rejects.toMatchObject({
        status: 400,
        code: 'VALIDATION_ERROR',
      });

      expect(repository.updateIncidentStatus).not.toHaveBeenCalled();
    });

    it('returns 400 VALIDATION_ERROR when cancelling with a blank reason', async () => {
      const { repository, state } = createFakeRepository();
      state.lockedIncident = makeIncident({ status: 'reported' });
      state.visibleIncident = state.lockedIncident;
      const service = createIncidentsService({ repository });

      await expect(
        service.transitionIncident(
          transitionArgs({
            input: { to: 'cancelled', reason: '   ' },
          }),
        ),
      ).rejects.toMatchObject({
        status: 400,
        code: 'VALIDATION_ERROR',
      });

      expect(repository.updateIncidentStatus).not.toHaveBeenCalled();
    });

    it('returns 400 VALIDATION_ERROR when resolving without a resolution note', async () => {
      const { repository, state } = createFakeRepository();
      state.lockedIncident = makeIncident({ status: 'in_progress' });
      state.visibleIncident = state.lockedIncident;
      const service = createIncidentsService({ repository });

      await expect(
        service.transitionIncident(
          transitionArgs({ input: { to: 'resolved' } }),
        ),
      ).rejects.toMatchObject({
        status: 400,
        code: 'VALIDATION_ERROR',
      });

      expect(repository.updateIncidentStatus).not.toHaveBeenCalled();
    });

    it('returns 400 VALIDATION_ERROR when resolving with a blank resolution note', async () => {
      const { repository, state } = createFakeRepository();
      state.lockedIncident = makeIncident({ status: 'in_progress' });
      state.visibleIncident = state.lockedIncident;
      const service = createIncidentsService({ repository });

      await expect(
        service.transitionIncident(
          transitionArgs({
            input: { to: 'resolved', resolutionNote: '   ' },
          }),
        ),
      ).rejects.toMatchObject({
        status: 400,
        code: 'VALIDATION_ERROR',
      });

      expect(repository.updateIncidentStatus).not.toHaveBeenCalled();
    });

    it('returns 409 INVALID_TRANSITION for reported to assigned via transitions', async () => {
      const { repository, state } = createFakeRepository();
      state.lockedIncident = makeIncident({ status: 'reported' });
      state.visibleIncident = state.lockedIncident;
      const service = createIncidentsService({ repository });

      await expect(
        service.transitionIncident(
          transitionArgs({ input: { to: 'assigned' } }),
        ),
      ).rejects.toMatchObject({
        status: 409,
        code: 'INVALID_TRANSITION',
      });

      expect(repository.updateIncidentStatus).not.toHaveBeenCalled();
    });

    it('returns 404 NOT_FOUND when a responder has no active team membership', async () => {
      const { repository, state } = createFakeRepository();
      state.lockedIncident = makeIncident({
        status: 'assigned',
        assignedTeamId: TEAM_ID,
      });
      state.visibleIncident = state.lockedIncident;
      state.member = null;
      const service = createIncidentsService({ repository });

      await expect(
        service.transitionIncident(
          transitionArgs({
            actorRole: 'responder',
            input: { to: 'in_progress' },
          }),
        ),
      ).rejects.toMatchObject({
        status: 404,
        code: 'NOT_FOUND',
      });

      expect(repository.updateIncidentStatus).not.toHaveBeenCalled();
    });

    it('checks responder membership before canTransition', async () => {
      const { repository, state } = createFakeRepository();
      state.lockedIncident = makeIncident({
        status: 'assigned',
        assignedTeamId: TEAM_ID,
      });
      state.visibleIncident = state.lockedIncident;
      state.member = null;
      const service = createIncidentsService({ repository });

      await expect(
        service.transitionIncident(
          transitionArgs({
            actorRole: 'responder',
            input: { to: 'cancelled', reason: 'No longer needed.' },
          }),
        ),
      ).rejects.toMatchObject({
        status: 404,
        code: 'NOT_FOUND',
      });

      expect(
        repository.lockIncidentForWrite.mock.invocationCallOrder[0],
      ).toBeLessThan(
        repository.findTeamMemberForAssignment.mock.invocationCallOrder[0],
      );
      expect(repository.updateIncidentStatus).not.toHaveBeenCalled();
    });
  });

  describe('updateIncident FR-18 edits', () => {
    it('allows a reporter to edit their own reported incident', async () => {
      const { repository, state, client } = createFakeRepository();
      const target = makeIncident({
        status: 'reported',
        reporterId: ACTOR_ID,
      });
      state.lockedIncident = target;
      state.visibleIncident = target;
      const service = createIncidentsService({ repository });

      const result = await service.updateIncident(
        updateArgs({
          actorRole: 'reporter',
          input: {
            title: '  Updated title  ',
            description: '  Updated description.  ',
          },
        }),
      );

      expect(result.title).toBe('Updated title');
      expect(result.description).toBe('Updated description.');
      expect(repository.updateIncident).toHaveBeenCalledWith(
        {
          scope: SCOPE,
          venueId: VENUE_ID,
          incidentId: INCIDENT_ID,
          changes: {
            title: 'Updated title',
            description: 'Updated description.',
          },
        },
        client,
      );
      expect(state.audits).toEqual([
        {
          actorId: ACTOR_ID,
          action: INCIDENT_AUDIT_ACTIONS.UPDATED,
          entityType: 'incident',
          entityId: INCIDENT_ID,
          details: {
            changedFields: ['title', 'description'],
            before: {
              title: 'Smoke near gate',
              description: 'Smoke reported near gate 4.',
            },
            after: {
              title: 'Updated title',
              description: 'Updated description.',
            },
          },
          ip: IP,
        },
      ]);
    });

    it('rejects a reporter edit after the incident leaves reported', async () => {
      const { repository, state } = createFakeRepository();
      const target = makeIncident({
        status: 'assigned',
        reporterId: ACTOR_ID,
        assignedTeamId: TEAM_ID,
      });
      state.lockedIncident = target;
      state.visibleIncident = target;
      const service = createIncidentsService({ repository });

      await expect(
        service.updateIncident(
          updateArgs({
            actorRole: 'reporter',
            input: { title: 'Updated title' },
          }),
        ),
      ).rejects.toMatchObject({
        status: 403,
        code: 'FORBIDDEN',
      });

      expect(repository.updateIncident).not.toHaveBeenCalled();
      expect(state.audits).toHaveLength(0);
    });

    it('rejects a responder edit', async () => {
      const { repository, state } = createFakeRepository();
      const target = makeIncident({
        status: 'reported',
        assignedTeamId: TEAM_ID,
      });
      state.lockedIncident = target;
      state.visibleIncident = target;
      const service = createIncidentsService({ repository });

      await expect(
        service.updateIncident(
          updateArgs({
            actorRole: 'responder',
            input: { title: 'Updated title' },
          }),
        ),
      ).rejects.toMatchObject({
        status: 403,
        code: 'FORBIDDEN',
      });

      expect(repository.updateIncident).not.toHaveBeenCalled();
      expect(state.audits).toHaveLength(0);
    });

    it('rejects a manager edit on a closed incident', async () => {
      const { repository, state } = createFakeRepository();
      const target = makeIncident({
        status: 'closed',
        closedAt: UPDATED_AT,
      });
      state.lockedIncident = target;
      state.visibleIncident = target;
      const service = createIncidentsService({ repository });

      await expect(
        service.updateIncident(
          updateArgs({
            actorRole: 'manager',
            input: { title: 'Updated title' },
          }),
        ),
      ).rejects.toMatchObject({
        status: 403,
        code: 'FORBIDDEN',
      });

      expect(repository.updateIncident).not.toHaveBeenCalled();
      expect(state.audits).toHaveLength(0);
    });

    it('does not update or audit when the edit has no changed values', async () => {
      const { repository, state } = createFakeRepository();
      const target = makeIncident({
        status: 'reported',
        reporterId: ACTOR_ID,
      });
      state.lockedIncident = target;
      state.visibleIncident = target;
      const service = createIncidentsService({ repository });

      const result = await service.updateIncident(
        updateArgs({
          actorRole: 'reporter',
          input: {
            title: target.title,
            description: target.description,
          },
        }),
      );

      expect(result).toEqual(toPublicIncident(target));
      expect(repository.updateIncident).not.toHaveBeenCalled();
      expect(repository.insertAuditLog).not.toHaveBeenCalled();
      expect(state.audits).toHaveLength(0);
    });
  });

  describe('comments', () => {
    it('returns 403 FORBIDDEN when a reporter comments on a closed incident', async () => {
      const { repository, state } = createFakeRepository();
      const closed = makeIncident({ status: 'closed', closedAt: UPDATED_AT });
      state.lockedIncident = closed;
      state.visibleIncident = closed;
      const service = createIncidentsService({ repository });

      await expect(
        service.addComment({
          actorId: ACTOR_ID,
          actorRole: 'reporter',
          scope: SCOPE,
          venueId: VENUE_ID,
          incidentId: INCIDENT_ID,
          input: { body: 'Still investigating.' },
          ip: IP,
        }),
      ).rejects.toMatchObject({
        status: 403,
        code: 'FORBIDDEN',
      });

      expect(repository.insertComment).not.toHaveBeenCalled();
    });

    it('allows a manager to comment on a closed incident', async () => {
      const { repository, state, client } = createFakeRepository();
      const closed = makeIncident({ status: 'closed', closedAt: UPDATED_AT });
      state.lockedIncident = closed;
      state.visibleIncident = closed;
      const service = createIncidentsService({ repository });

      const result = await service.addComment({
        actorId: ACTOR_ID,
        actorRole: 'manager',
        scope: SCOPE,
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
        input: { body: '  Closing note  ' },
        ip: IP,
      });

      expect(result).toEqual(state.comment);
      expect(repository.insertComment).toHaveBeenCalledWith(
        {
          scope: SCOPE,
          venueId: VENUE_ID,
          incidentId: INCIDENT_ID,
          authorId: ACTOR_ID,
          body: 'Closing note',
        },
        client,
      );
    });

    it('writes incident.commented when a manager comments on a closed incident', async () => {
      const { repository, state } = createFakeRepository();
      const closed = makeIncident({ status: 'closed', closedAt: UPDATED_AT });
      state.lockedIncident = closed;
      state.visibleIncident = closed;
      const service = createIncidentsService({ repository });

      await service.addComment({
        actorId: ACTOR_ID,
        actorRole: 'manager',
        scope: SCOPE,
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
        input: { body: '  Closing note  ' },
        ip: IP,
      });

      expect(state.audits).toEqual([
        {
          actorId: ACTOR_ID,
          action: INCIDENT_AUDIT_ACTIONS.COMMENTED,
          entityType: 'incident',
          entityId: INCIDENT_ID,
          details: {
            changedFields: ['comments'],
            before: null,
            after: {
              commentId: state.comment.id,
              authorId: ACTOR_ID,
            },
          },
          ip: IP,
        },
      ]);
    });
  });

  describe('assignment', () => {
    it('returns 403 FORBIDDEN when a responder assigns an incident', async () => {
      const { repository, state } = createFakeRepository();
      const reported = makeIncident({ status: 'reported' });
      state.lockedIncident = reported;
      state.visibleIncident = reported;
      const service = createIncidentsService({ repository });

      await expect(
        service.assignIncident({
          actorId: ACTOR_ID,
          actorRole: 'responder',
          scope: SCOPE,
          venueId: VENUE_ID,
          incidentId: INCIDENT_ID,
          input: { teamId: TEAM_ID },
          ip: IP,
        }),
      ).rejects.toMatchObject({
        status: 403,
        code: 'FORBIDDEN',
      });

      expect(repository.updateIncidentStatus).not.toHaveBeenCalled();
    });

    it('returns 409 TEAM_NOT_ACTIVE when assigning to an inactive team', async () => {
      const { repository, state } = createFakeRepository();
      const reported = makeIncident({ status: 'reported' });
      state.lockedIncident = reported;
      state.visibleIncident = reported;
      state.team = { id: TEAM_ID, isActive: false };
      const service = createIncidentsService({ repository });

      await expect(
        service.assignIncident({
          actorId: ACTOR_ID,
          actorRole: 'manager',
          scope: SCOPE,
          venueId: VENUE_ID,
          incidentId: INCIDENT_ID,
          input: { teamId: TEAM_ID },
          ip: IP,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: 'TEAM_NOT_ACTIVE',
      });

      expect(repository.updateIncidentStatus).not.toHaveBeenCalled();
    });

    it('returns 409 MEMBER_NOT_ELIGIBLE when the assignee is not an eligible team member', async () => {
      const { repository, state } = createFakeRepository();
      const reported = makeIncident({ status: 'reported' });
      state.lockedIncident = reported;
      state.visibleIncident = reported;
      state.member = null;
      const service = createIncidentsService({ repository });

      await expect(
        service.assignIncident({
          actorId: ACTOR_ID,
          actorRole: 'manager',
          scope: SCOPE,
          venueId: VENUE_ID,
          incidentId: INCIDENT_ID,
          input: { teamId: TEAM_ID, userId: OTHER_USER_ID },
          ip: IP,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: 'MEMBER_NOT_ELIGIBLE',
      });

      expect(repository.updateIncidentStatus).not.toHaveBeenCalled();
    });

    it('writes incident.assigned for a successful assignment', async () => {
      const { repository, state } = createFakeRepository();
      const reported = makeIncident({ status: 'reported' });
      state.lockedIncident = reported;
      state.visibleIncident = reported;
      state.member = { userId: OTHER_USER_ID };
      const service = createIncidentsService({ repository });

      await service.assignIncident({
        actorId: ACTOR_ID,
        actorRole: 'manager',
        scope: SCOPE,
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
        input: { teamId: TEAM_ID, userId: OTHER_USER_ID },
        ip: IP,
      });

      expect(state.audits).toEqual([
        {
          actorId: ACTOR_ID,
          action: INCIDENT_AUDIT_ACTIONS.ASSIGNED,
          entityType: 'incident',
          entityId: INCIDENT_ID,
          details: {
            changedFields: ['status', 'assignedTeamId', 'assignedUserId'],
            before: {
              status: 'reported',
              assignedTeamId: null,
              assignedUserId: null,
            },
            after: {
              status: 'assigned',
              assignedTeamId: TEAM_ID,
              assignedUserId: OTHER_USER_ID,
            },
          },
          ip: IP,
        },
      ]);
    });
  });

  describe('timeline', () => {
    it('excludes incident.commented audit rows from the timeline', async () => {
      const { repository, state } = createFakeRepository();
      state.visibleIncident = makeIncident();
      state.timeline = [
        {
          id: 2,
          actorId: ACTOR_ID,
          action: INCIDENT_AUDIT_ACTIONS.UPDATED,
          details: {},
          createdAt: CREATED_AT,
        },
        {
          id: 1,
          actorId: ACTOR_ID,
          action: INCIDENT_AUDIT_ACTIONS.COMMENTED,
          details: {},
          createdAt: CREATED_AT,
        },
      ];
      state.comments = [];
      const service = createIncidentsService({ repository });

      const result = await service.getTimeline({
        scope: SCOPE,
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
        viewer: { id: ACTOR_ID, role: 'manager' },
      });

      expect(result.map((entry) => `${entry.source}:${entry.id}`)).toEqual([
        'audit:2',
      ]);
    });

    it('orders an audit row before a comment when timestamps are equal', async () => {
      const { repository, state } = createFakeRepository();
      const sameTime = new Date('2026-12-15T11:00:00.000Z');
      state.visibleIncident = makeIncident();
      state.timeline = [
        {
          id: 10,
          actorId: ACTOR_ID,
          action: INCIDENT_AUDIT_ACTIONS.UPDATED,
          details: {},
          createdAt: sameTime,
        },
      ];
      state.comments = [
        {
          id: 1,
          incidentId: INCIDENT_ID,
          authorId: ACTOR_ID,
          body: 'Comment',
          createdAt: sameTime,
        },
      ];
      const service = createIncidentsService({ repository });

      const result = await service.getTimeline({
        scope: SCOPE,
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
        viewer: { id: ACTOR_ID, role: 'manager' },
      });

      expect(result.map((entry) => `${entry.source}:${entry.id}`)).toEqual([
        'audit:10',
        'comment:1',
      ]);
    });

    it('orders same-source timeline rows by numeric id ascending', async () => {
      const { repository, state } = createFakeRepository();
      const sameTime = new Date('2026-12-15T11:00:00.000Z');
      state.visibleIncident = makeIncident();
      state.timeline = [
        {
          id: 10,
          actorId: ACTOR_ID,
          action: INCIDENT_AUDIT_ACTIONS.CREATED,
          details: {},
          createdAt: sameTime,
        },
        {
          id: 2,
          actorId: ACTOR_ID,
          action: INCIDENT_AUDIT_ACTIONS.UPDATED,
          details: {},
          createdAt: sameTime,
        },
      ];
      state.comments = [];
      const service = createIncidentsService({ repository });

      const result = await service.getTimeline({
        scope: SCOPE,
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
        viewer: { id: ACTOR_ID, role: 'manager' },
      });

      expect(result.map((entry) => `${entry.source}:${entry.id}`)).toEqual([
        'audit:2',
        'audit:10',
      ]);
    });
  });

  describe('lock order', () => {
    it('locks before reading in updateIncident', async () => {
      const { repository, state } = createFakeRepository();
      const target = makeIncident({
        status: 'reported',
        reporterId: ACTOR_ID,
      });
      state.lockedIncident = target;
      state.visibleIncident = target;
      const service = createIncidentsService({ repository });

      await service.updateIncident({
        actorId: ACTOR_ID,
        actorRole: 'reporter',
        scope: SCOPE,
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
        input: { title: 'Updated title' },
        ip: IP,
      });

      expect(
        repository.lockIncidentForWrite.mock.invocationCallOrder[0],
      ).toBeLessThan(
        repository.findIncidentById.mock.invocationCallOrder[0],
      );
    });

    it('locks before reading in assignIncident', async () => {
      const { repository, state } = createFakeRepository();
      const target = makeIncident({
        status: 'reported',
        reporterId: ACTOR_ID,
      });
      state.lockedIncident = target;
      state.visibleIncident = target;
      const service = createIncidentsService({ repository });

      await service.assignIncident({
        actorId: ACTOR_ID,
        actorRole: 'manager',
        scope: SCOPE,
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
        input: { teamId: TEAM_ID },
        ip: IP,
      });

      expect(
        repository.lockIncidentForWrite.mock.invocationCallOrder[0],
      ).toBeLessThan(
        repository.findIncidentById.mock.invocationCallOrder[0],
      );
    });

    it('locks before reading in addComment', async () => {
      const { repository, state } = createFakeRepository();
      const target = makeIncident({
        status: 'reported',
        reporterId: ACTOR_ID,
      });
      state.lockedIncident = target;
      state.visibleIncident = target;
      const service = createIncidentsService({ repository });

      await service.addComment({
        actorId: ACTOR_ID,
        actorRole: 'reporter',
        scope: SCOPE,
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
        input: { body: 'Note' },
        ip: IP,
      });

      expect(
        repository.lockIncidentForWrite.mock.invocationCallOrder[0],
      ).toBeLessThan(
        repository.findIncidentById.mock.invocationCallOrder[0],
      );
    });
  });

  describe('reads', () => {
    it('returns 400 INVALID_CURSOR for an invalid list cursor', async () => {
      const { repository } = createFakeRepository();
      const service = createIncidentsService({ repository });

      await expect(
        service.listIncidents({
          scope: SCOPE,
          venueId: VENUE_ID,
          viewer: { id: ACTOR_ID, role: 'manager' },
          query: { limit: 50, cursor: 'not-a-cursor' },
        }),
      ).rejects.toMatchObject({
        status: 400,
        code: 'INVALID_CURSOR',
      });

      expect(repository.listIncidents).not.toHaveBeenCalled();
    });

    it('returns 404 NOT_FOUND when getIncident misses', async () => {
      const { repository, state } = createFakeRepository();
      state.visibleIncident = null;
      const service = createIncidentsService({ repository });

      await expect(
        service.getIncident({
          scope: SCOPE,
          venueId: VENUE_ID,
          incidentId: INCIDENT_ID,
          viewer: { id: ACTOR_ID, role: 'manager' },
        }),
      ).rejects.toMatchObject({
        status: 404,
        code: 'NOT_FOUND',
      });

      expect(repository.listComments).not.toHaveBeenCalled();
      expect(repository.listTimeline).not.toHaveBeenCalled();
    });
  });

  describe('transition success', () => {
    it('writes the incident.status_changed row fields on transition success', async () => {
      const { repository, state } = createFakeRepository();
      const target = makeIncident({
        status: 'assigned',
        assignedTeamId: TEAM_ID,
      });
      state.lockedIncident = target;
      state.visibleIncident = target;
      const service = createIncidentsService({ repository });

      await service.transitionIncident({
        actorId: ACTOR_ID,
        actorRole: 'manager',
        scope: SCOPE,
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
        input: { to: 'in_progress' },
        ip: IP,
      });

      expect(state.audits).toEqual([
        {
          actorId: ACTOR_ID,
          action: INCIDENT_AUDIT_ACTIONS.STATUS_CHANGED,
          entityType: 'incident',
          entityId: INCIDENT_ID,
          details: {
            changedFields: ['status'],
            fromStatus: 'assigned',
            toStatus: 'in_progress',
            before: {
              status: 'assigned',
              statusReason: null,
              resolutionNote: null,
              resolvedAt: null,
              closedAt: null,
              cancelledAt: null,
            },
            after: {
              status: 'in_progress',
              statusReason: null,
              resolutionNote: null,
              resolvedAt: null,
              closedAt: null,
              cancelledAt: null,
            },
          },
          ip: IP,
        },
      ]);
    });
  });
});
