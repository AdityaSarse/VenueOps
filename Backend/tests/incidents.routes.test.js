import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { hashPassword } from '../src/lib/password.js';
import { createAccessToken } from '../src/lib/tokens.js';
import { createIncidentsController } from '../src/modules/incidents/incidents.controller.js';
import { incidentsRouteDefinitions } from '../src/modules/incidents/incidents.routes.js';
import { createIncidentsService } from '../src/modules/incidents/incidents.service.js';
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
const INCIDENT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_INCIDENT_ID = '22222222-2222-4222-8222-222222222222';
const VENUE_B_INCIDENT_ID = '33333333-3333-4333-8333-333333333333';
const LOCATION_ID = '44444444-4444-4444-8444-444444444444';
const TEAM_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_REPORTER_ID = '77777777-7777-4777-8777-777777777777';
const NEW_INCIDENT_ID = '88888888-8888-4888-8888-888888888888';
const NOW = new Date('2026-12-15T10:00:00.000Z');
const UPDATED_AT = new Date('2026-12-15T10:05:00.000Z');
const REPLAY_KEY = 'idempotency-key-123';
const CONFLICT_KEY = 'conflict-key-12345';

const INCIDENTS_PATH = `/venues/${VENUE_A.id}/incidents`;
const DETAIL_PATH = `${INCIDENTS_PATH}/${INCIDENT_ID}`;
const VENUE_B_INCIDENT_PATH = `${INCIDENTS_PATH}/${VENUE_B_INCIDENT_ID}`;
const ASSIGN_PATH = `${DETAIL_PATH}/assign`;
const TRANSITION_PATH = `${DETAIL_PATH}/transitions`;
const COMMENT_PATH = `${DETAIL_PATH}/comments`;
const TIMELINE_PATH = `${DETAIL_PATH}/timeline`;

const ROUTES = [
  ['post', INCIDENTS_PATH],
  ['get', INCIDENTS_PATH],
  ['get', DETAIL_PATH],
  ['patch', DETAIL_PATH],
  ['post', ASSIGN_PATH],
  ['post', TRANSITION_PATH],
  ['post', COMMENT_PATH],
  ['get', TIMELINE_PATH],
];

const CREATE_BODY = {
  locationId: LOCATION_ID,
  type: 'fire_safety',
  severity: 'high',
  title: 'Fire alarm',
  description: 'Smoke reported',
};

let passwordHash;

beforeAll(async () => {
  passwordHash = await hashPassword(DEFAULT_PASSWORD);
});

function makeIncident(overrides = {}) {
  return {
    id: INCIDENT_ID,
    venueId: VENUE_A.id,
    locationId: LOCATION_ID,
    type: 'fire_safety',
    severity: 'high',
    status: 'reported',
    title: 'Fire alarm',
    description: 'Smoke reported',
    reporterId: OTHER_REPORTER_ID,
    assignedTeamId: null,
    assignedUserId: null,
    idempotencyKey: null,
    resolutionNote: null,
    statusReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    resolvedAt: null,
    closedAt: null,
    cancelledAt: null,
    ...overrides,
  };
}

function createFakeIncidentsRepository() {
  const client = { name: 'transaction-client' };
  const state = {
    venues: {
      [VENUE_A.id]: { id: VENUE_A.id, isActive: true },
      [VENUE_B.id]: { id: VENUE_B.id, isActive: true },
    },
    location: { id: LOCATION_ID, isActive: true },
    team: { id: TEAM_ID, isActive: true },
    incidents: [],
    teamMemberships: [],
    comments: [],
    timeline: [],
    audits: [],
    nextIncidentId: NEW_INCIDENT_ID,
    nextCommentId: 1,
  };

  function inScope(scope, venueId) {
    return Boolean(scope) && (scope.isGlobal || scope.venueIds.includes(venueId));
  }

  function visible(incident, viewer) {
    if (!viewer || typeof viewer.role !== 'string') {
      return false;
    }

    if (viewer.role === 'admin' || viewer.role === 'manager') {
      return true;
    }

    if (typeof viewer.id !== 'string') {
      return false;
    }

    if (viewer.role === 'responder') {
      return (
        typeof incident.assignedTeamId === 'string' &&
        state.teamMemberships.some(
          (member) =>
            member.teamId === incident.assignedTeamId &&
            member.userId === viewer.id,
        )
      );
    }

    if (viewer.role === 'reporter') {
      return incident.reporterId === viewer.id;
    }

    return false;
  }

  function findIncident(venueId, incidentId) {
    return (
      state.incidents.find(
        (incident) =>
          incident.venueId === venueId && incident.id === incidentId,
      ) ?? null
    );
  }

  function updateFields(incident, changes) {
    Object.assign(incident, changes, { updatedAt: UPDATED_AT });
    return incident;
  }

  const repository = {
    withTransaction: vi.fn(async (fn) => fn(client)),
    findVenueForIncidentRead: vi.fn(async ({ scope, venueId }) =>
      inScope(scope, venueId) ? (state.venues[venueId] ?? null) : null,
    ),
    findVenueForIncidentWrite: vi.fn(async ({ scope, venueId }) =>
      inScope(scope, venueId) ? (state.venues[venueId] ?? null) : null,
    ),
    findLocationForIncidentCreate: vi.fn(
      async ({ scope, venueId, locationId }) =>
        inScope(scope, venueId) &&
        venueId === VENUE_A.id &&
        locationId === state.location.id
          ? state.location
          : null,
    ),
    findIncidentById: vi.fn(async ({ scope, venueId, incidentId, viewer }) => {
      if (!inScope(scope, venueId)) {
        return null;
      }
      const incident = findIncident(venueId, incidentId);
      return incident && visible(incident, viewer) ? incident : null;
    }),
    lockIncidentForWrite: vi.fn(async ({ scope, venueId, incidentId }) => {
      if (!inScope(scope, venueId)) {
        return null;
      }
      return findIncident(venueId, incidentId);
    }),
    listIncidents: vi.fn(async ({ scope, venueId, viewer, limit }) => {
      if (!inScope(scope, venueId)) {
        return [];
      }
      return state.incidents
        .filter(
          (incident) =>
            incident.venueId === venueId && visible(incident, viewer),
        )
        .slice(0, limit + 1);
    }),
    findIncidentByIdempotencyKey: vi.fn(
      async ({ venueId, reporterId, idempotencyKey }) =>
        state.incidents.find(
          (incident) =>
            incident.venueId === venueId &&
            incident.reporterId === reporterId &&
            incident.idempotencyKey === idempotencyKey,
        ) ?? null,
    ),
    createIncidentIdempotent: vi.fn(async (input) => {
      const incident = makeIncident({
        id: state.nextIncidentId,
        venueId: input.venueId,
        locationId: input.locationId,
        type: input.type,
        severity: input.severity,
        title: input.title,
        description: input.description,
        reporterId: input.reporterId,
        idempotencyKey: input.idempotencyKey,
      });
      state.incidents.push(incident);
      return { incident, inserted: true };
    }),
    updateIncident: vi.fn(async ({ scope, venueId, incidentId, changes }) => {
      if (!inScope(scope, venueId)) {
        return null;
      }
      const incident = findIncident(venueId, incidentId);
      return incident ? updateFields(incident, changes) : null;
    }),
    updateIncidentStatus: vi.fn(
      async ({ scope, venueId, incidentId, changes }) => {
        if (!inScope(scope, venueId)) {
          return null;
        }
        const incident = findIncident(venueId, incidentId);
        return incident ? updateFields(incident, changes) : null;
      },
    ),
    findTeamForAssignment: vi.fn(async ({ scope, venueId, teamId }) => {
      if (!inScope(scope, venueId) || !state.team || state.team.id !== teamId) {
        return null;
      }
      return state.team;
    }),
    findTeamMemberForAssignment: vi.fn(
      async ({ scope, venueId, teamId, userId }) => {
        if (!inScope(scope, venueId)) {
          return null;
        }
        const found = state.teamMemberships.some(
          (member) =>
            member.teamId === teamId && member.userId === userId,
        );
        return found ? { userId } : null;
      },
    ),
    insertComment: vi.fn(
      async ({ scope, venueId, incidentId, authorId, body }) => {
        if (!inScope(scope, venueId) || !findIncident(venueId, incidentId)) {
          return null;
        }
        const comment = {
          id: state.nextCommentId,
          incidentId,
          authorId,
          body,
          createdAt: NOW,
        };
        state.nextCommentId += 1;
        state.comments.push(comment);
        return comment;
      },
    ),
    listComments: vi.fn(async ({ scope, venueId, incidentId }) => {
      if (!inScope(scope, venueId) || !findIncident(venueId, incidentId)) {
        return [];
      }
      return state.comments.filter(
        (comment) => comment.incidentId === incidentId,
      );
    }),
    listTimeline: vi.fn(async ({ scope, venueId, incidentId }) => {
      if (!inScope(scope, venueId) || !findIncident(venueId, incidentId)) {
        return [];
      }
      return state.timeline;
    }),
    insertAuditLog: vi.fn(async (entry) => {
      state.audits.push(entry);
      return String(state.audits.length);
    }),
  };

  return { repository, state };
}

function makeRoleUser(role, venues, email) {
  return makeFakeUser({
    name: `${role} user`,
    email,
    passwordHash,
    role,
    mustChangePassword: false,
    venues,
  });
}

function createIncidentRouteTestApp() {
  const { repository, state } = createFakeAuthRepository();
  const admin = makeRoleUser('admin', [], 'incident-admin@example.com');
  const venueAManager = makeRoleUser(
    'manager',
    [VENUE_A],
    'incident-manager@example.com',
  );
  const reporter = makeRoleUser(
    'reporter',
    [VENUE_A],
    'incident-reporter@example.com',
  );
  const responder = makeRoleUser(
    'responder',
    [VENUE_A],
    'incident-responder@example.com',
  );
  state.users.push(admin, venueAManager, reporter, responder);

  const fake = createFakeIncidentsRepository();
  const incidentsService = createIncidentsService({ repository: fake.repository });
  const incidentsController = createIncidentsController({ incidentsService });
  const { app } = createAuthTestApp({
    repository,
    dependencies: { incidentsController },
    definitions: incidentsRouteDefinitions,
  });

  return { app, fake, admin, venueAManager, reporter, responder };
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

function expectNoStore(response) {
  expect(response.headers['cache-control']).toBe('no-store');
}

describe('incidents routes', () => {
  describe('authentication', () => {
    it.each(ROUTES)(
      'returns 401 for unauthenticated %s %s',
      async (method, path) => {
        const { app } = createIncidentRouteTestApp();
        const response = await request(app)[method](path).send({});

        expect(response.status).toBe(401);
        expect(response.body.error).toMatchObject({
          code: 'UNAUTHENTICATED',
        });
        expectNoStore(response);
      },
    );
  });

  describe('authorization and row rules', () => {
    it('returns 403 for responder and reporter on assign', async () => {
      const { app, fake, responder, reporter } =
        createIncidentRouteTestApp();

      for (const user of [responder, reporter]) {
        const response = await request(app)
          .post(ASSIGN_PATH)
          .set(authFor(user))
          .send({ teamId: TEAM_ID });

        expect(response.status).toBe(403);
        expect(response.body.error).toMatchObject({ code: 'FORBIDDEN' });
        expectNoStore(response);
      }

      expect(fake.repository.withTransaction).not.toHaveBeenCalled();
    });

    it('returns 403 for reporter on transitions', async () => {
      const { app, fake, reporter } = createIncidentRouteTestApp();

      const response = await request(app)
        .post(TRANSITION_PATH)
        .set(authFor(reporter))
        .send({ to: 'in_progress' });

      expect(response.status).toBe(403);
      expect(response.body.error).toMatchObject({ code: 'FORBIDDEN' });
      expect(fake.repository.withTransaction).not.toHaveBeenCalled();
      expectNoStore(response);
    });

    it('returns 404 or 409 instead of 403 when a responder is denied a transition', async () => {
      const { app, fake, reporter, responder } =
        createIncidentRouteTestApp();
      fake.state.incidents = [
        makeIncident({
          status: 'assigned',
          assignedTeamId: TEAM_ID,
          reporterId: reporter.id,
        }),
      ];

      const noTeam = await request(app)
        .post(TRANSITION_PATH)
        .set(authFor(responder))
        .send({ to: 'cancelled', reason: 'No longer needed' });

      expect(noTeam.status).toBe(404);
      expect(noTeam.body.error).toMatchObject({ code: 'NOT_FOUND' });

      fake.state.teamMemberships = [
        { teamId: TEAM_ID, userId: responder.id },
      ];

      const deniedRole = await request(app)
        .post(TRANSITION_PATH)
        .set(authFor(responder))
        .send({ to: 'cancelled', reason: 'No longer needed' });

      expect(deniedRole.status).toBe(409);
      expect(deniedRole.body.error).toMatchObject({
        code: 'INVALID_TRANSITION',
      });
      expect(fake.repository.updateIncidentStatus).not.toHaveBeenCalled();
    });

    it('returns 403 for reporter PATCH after leaving Reported', async () => {
      const { app, fake, reporter } = createIncidentRouteTestApp();
      fake.state.incidents = [
        makeIncident({
          status: 'assigned',
          assignedTeamId: TEAM_ID,
          reporterId: reporter.id,
        }),
      ];

      const response = await request(app)
        .patch(DETAIL_PATH)
        .set(authFor(reporter))
        .send({ title: 'Updated while assigned' });

      expect(response.status).toBe(403);
      expect(response.body.error).toMatchObject({ code: 'FORBIDDEN' });
      expect(fake.repository.updateIncident).not.toHaveBeenCalled();
      expect(fake.repository.insertAuditLog).not.toHaveBeenCalled();
      expectNoStore(response);
    });
  });

  describe('validation and idempotency', () => {
    it('returns 400 for missing or blank Idempotency-Key', async () => {
      const { app, fake, reporter } = createIncidentRouteTestApp();

      const missing = await request(app)
        .post(INCIDENTS_PATH)
        .set(authFor(reporter))
        .send(CREATE_BODY);

      expect(missing.status).toBe(400);
      expect(missing.body.error).toMatchObject({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
      });
      expect(fake.repository.withTransaction).not.toHaveBeenCalled();

      const blank = await request(app)
        .post(INCIDENTS_PATH)
        .set(authFor(reporter))
        .set('Idempotency-Key', '   ')
        .send(CREATE_BODY);

      expect(blank.status).toBe(400);
      expect(blank.body.error).toMatchObject({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
      });
      expect(fake.repository.withTransaction).not.toHaveBeenCalled();
    });

    it('returns 400 for an Idempotency-Key shorter than 8 characters', async () => {
      const { app, fake, reporter } = createIncidentRouteTestApp();

      const response = await request(app)
        .post(INCIDENTS_PATH)
        .set(authFor(reporter))
        .set('Idempotency-Key', 'short')
        .send(CREATE_BODY);

      expect(response.status).toBe(400);
      expect(response.body.error).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(response.body.error.details).toContainEqual(
        expect.objectContaining({ field: 'Idempotency-Key' }),
      );
      expect(fake.repository.withTransaction).not.toHaveBeenCalled();
    });

    it('returns 400 for q of 2 characters', async () => {
      const { app, fake, reporter } = createIncidentRouteTestApp();

      const response = await request(app)
        .get(INCIDENTS_PATH)
        .set(authFor(reporter))
        .query({ q: 'ab' });

      expect(response.status).toBe(400);
      expect(response.body.error).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(fake.repository.listIncidents).not.toHaveBeenCalled();
    });

    it('returns 400 for a missing cancel reason', async () => {
      const { app, fake, admin, reporter } = createIncidentRouteTestApp();
      fake.state.incidents = [
        makeIncident({
          status: 'assigned',
          assignedTeamId: TEAM_ID,
          reporterId: reporter.id,
        }),
      ];

      const response = await request(app)
        .post(TRANSITION_PATH)
        .set(authFor(admin))
        .send({ to: 'cancelled' });

      expect(response.status).toBe(400);
      expect(response.body.error).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(response.body.error.details).toContainEqual(
        expect.objectContaining({ field: 'reason' }),
      );
      expect(fake.repository.updateIncidentStatus).not.toHaveBeenCalled();
      expect(fake.repository.insertAuditLog).not.toHaveBeenCalled();
    });

    it('returns 400 for an invalid venueId or incidentId before any service call', async () => {
      const { app, fake, reporter } = createIncidentRouteTestApp();

      const invalidVenue = await request(app)
        .get('/venues/not-a-uuid/incidents')
        .set(authFor(reporter));

      expect(invalidVenue.status).toBe(400);
      expect(invalidVenue.body.error).toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      expect(fake.repository.findVenueForIncidentRead).not.toHaveBeenCalled();
      expect(fake.repository.listIncidents).not.toHaveBeenCalled();

      const invalidIncident = await request(app)
        .get(`/venues/${VENUE_A.id}/incidents/not-a-uuid`)
        .set(authFor(reporter));

      expect(invalidIncident.status).toBe(400);
      expect(invalidIncident.body.error).toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      expect(fake.repository.findIncidentById).not.toHaveBeenCalled();
      expect(fake.repository.withTransaction).not.toHaveBeenCalled();
    });

    it('sets Idempotent-Replayed on replay and omits it on 201', async () => {
      const { app, fake, reporter } = createIncidentRouteTestApp();

      const first = await request(app)
        .post(INCIDENTS_PATH)
        .set(authFor(reporter))
        .set('Idempotency-Key', REPLAY_KEY)
        .send(CREATE_BODY);

      expect(first.status).toBe(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();

      const replay = await request(app)
        .post(INCIDENTS_PATH)
        .set(authFor(reporter))
        .set('Idempotency-Key', REPLAY_KEY)
        .send(CREATE_BODY);

      expect(replay.status).toBe(200);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body.incident.id).toBe(first.body.incident.id);
      expect(fake.repository.createIncidentIdempotent).toHaveBeenCalledTimes(1);
      expect(fake.repository.insertAuditLog).toHaveBeenCalledTimes(1);
    });
  });

  describe('visibility, caching and success paths', () => {
    it.each(['admin', 'venue A manager', 'reporter'])(
      'returns 404 for a venue B incident under venue A for %s',
      async (label) => {
        const { app, fake, admin, venueAManager, reporter } =
          createIncidentRouteTestApp();
        fake.state.incidents = [
          makeIncident({
            id: VENUE_B_INCIDENT_ID,
            venueId: VENUE_B.id,
            reporterId: reporter.id,
          }),
        ];
        const users = {
          admin,
          'venue A manager': venueAManager,
          reporter,
        };

        const response = await request(app)
          .get(VENUE_B_INCIDENT_PATH)
          .set(authFor(users[label]));

        expect(response.status).toBe(404);
        expect(response.body.error).toMatchObject({ code: 'NOT_FOUND' });
        expectNoStore(response);
      },
    );

    it('sets Cache-Control: no-store on success and error responses', async () => {
      const { app, fake, reporter, responder } =
        createIncidentRouteTestApp();
      fake.state.incidents = [
        makeIncident({
          id: INCIDENT_ID,
          reporterId: reporter.id,
          idempotencyKey: CONFLICT_KEY,
          title: 'Original title',
          description: 'Original description',
        }),
      ];

      const success = await request(app)
        .get(INCIDENTS_PATH)
        .set(authFor(reporter));
      expect(success.status).toBe(200);
      expectNoStore(success);

      const unauthenticated = await request(app).get(INCIDENTS_PATH);
      expect(unauthenticated.status).toBe(401);
      expectNoStore(unauthenticated);

      const invalidQuery = await request(app)
        .get(INCIDENTS_PATH)
        .set(authFor(reporter))
        .query({ q: 'ab' });
      expect(invalidQuery.status).toBe(400);
      expectNoStore(invalidQuery);

      const forbidden = await request(app)
        .post(ASSIGN_PATH)
        .set(authFor(responder))
        .send({ teamId: TEAM_ID });
      expect(forbidden.status).toBe(403);
      expectNoStore(forbidden);

      const missing = await request(app)
        .get(`${INCIDENTS_PATH}/${OTHER_INCIDENT_ID}`)
        .set(authFor(reporter));
      expect(missing.status).toBe(404);
      expectNoStore(missing);

      const conflict = await request(app)
        .post(INCIDENTS_PATH)
        .set(authFor(reporter))
        .set('Idempotency-Key', CONFLICT_KEY)
        .send({
          ...CREATE_BODY,
          title: 'Different title',
        });
      expect(conflict.status).toBe(409);
      expectNoStore(conflict);
    });

    it('lists only the reporter\'s own incidents', async () => {
      const { app, fake, reporter } = createIncidentRouteTestApp();
      fake.state.incidents = [
        makeIncident({
          id: INCIDENT_ID,
          reporterId: reporter.id,
          title: 'Mine',
        }),
        makeIncident({
          id: OTHER_INCIDENT_ID,
          reporterId: OTHER_REPORTER_ID,
          title: 'Theirs',
        }),
      ];

      const response = await request(app)
        .get(INCIDENTS_PATH)
        .set(authFor(reporter));

      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(1);
      expect(response.body.data[0]).toMatchObject({
        id: INCIDENT_ID,
        title: 'Mine',
      });
      expect(fake.repository.listIncidents).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: expect.objectContaining({
            isGlobal: false,
            venueIds: [VENUE_A.id],
          }),
          venueId: VENUE_A.id,
          viewer: { id: reporter.id, role: 'reporter' },
        }),
      );
      expectNoStore(response);
    });

    it('returns the planned success statuses and response envelopes for all eight routes', async () => {
      const { app, fake, admin, reporter } = createIncidentRouteTestApp();
      fake.state.incidents = [
        makeIncident({
          id: INCIDENT_ID,
          reporterId: reporter.id,
          title: 'Original title',
          description: 'Original description',
        }),
      ];

      const created = await request(app)
        .post(INCIDENTS_PATH)
        .set(authFor(reporter))
        .set('Idempotency-Key', 'create-key-123456')
        .send(CREATE_BODY);
      expect(created.status).toBe(201);
      expect(created.body.incident).toMatchObject({
        title: CREATE_BODY.title,
        status: 'reported',
      });

      const listed = await request(app)
        .get(INCIDENTS_PATH)
        .set(authFor(reporter));
      expect(listed.status).toBe(200);
      expect(Array.isArray(listed.body.data)).toBe(true);
      expect(listed.body).toHaveProperty('nextCursor', null);

      const detail = await request(app)
        .get(DETAIL_PATH)
        .set(authFor(reporter));
      expect(detail.status).toBe(200);
      expect(detail.body.incident).toMatchObject({
        id: INCIDENT_ID,
        comments: [],
        timeline: [],
      });

      const updated = await request(app)
        .patch(DETAIL_PATH)
        .set(authFor(reporter))
        .send({ title: 'Updated title' });
      expect(updated.status).toBe(200);
      expect(updated.body.incident).toMatchObject({
        id: INCIDENT_ID,
        title: 'Updated title',
        status: 'reported',
      });

      const assigned = await request(app)
        .post(ASSIGN_PATH)
        .set(authFor(admin))
        .send({ teamId: TEAM_ID });
      expect(assigned.status).toBe(200);
      expect(assigned.body.incident).toMatchObject({
        id: INCIDENT_ID,
        status: 'assigned',
        assignedTeamId: TEAM_ID,
      });

      const transitioned = await request(app)
        .post(TRANSITION_PATH)
        .set(authFor(admin))
        .send({ to: 'in_progress' });
      expect(transitioned.status).toBe(200);
      expect(transitioned.body.incident).toMatchObject({
        id: INCIDENT_ID,
        status: 'in_progress',
      });

      const commented = await request(app)
        .post(COMMENT_PATH)
        .set(authFor(reporter))
        .send({ body: 'Confirmed safe' });
      expect(commented.status).toBe(201);
      expect(commented.body.comment).toMatchObject({
        incidentId: INCIDENT_ID,
        authorId: reporter.id,
        body: 'Confirmed safe',
      });

      const timeline = await request(app)
        .get(TIMELINE_PATH)
        .set(authFor(reporter));
      expect(timeline.status).toBe(200);
      expect(Array.isArray(timeline.body.timeline)).toBe(true);
      expect(timeline.body.timeline).toHaveLength(1);
      expect(timeline.body.timeline[0]).toMatchObject({
        body: 'Confirmed safe',
        actorId: reporter.id,
      });
    });
  });
});
