import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { hashPassword } from '../src/lib/password.js';
import { createAccessToken } from '../src/lib/tokens.js';
import { authRouteDefinitions } from '../src/modules/auth/auth.routes.js';
import { createTeamsController } from '../src/modules/teams/teams.controller.js';
import { teamsRouteDefinitions } from '../src/modules/teams/teams.routes.js';
import {
  TEAM_AUDIT_ACTIONS,
  createTeamsService,
} from '../src/modules/teams/teams.service.js';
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
const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-15T10:00:00.000Z');
const UPDATED_AT = new Date('2026-12-15T10:05:00.000Z');

let passwordHash;

beforeAll(async () => {
  passwordHash = await hashPassword(DEFAULT_PASSWORD);
});

function makeTeam(overrides = {}) {
  return {
    id: TEAM_ID,
    venueId: VENUE_A.id,
    name: 'Security North',
    type: 'security',
    isActive: true,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeMember(overrides = {}) {
  return {
    id: USER_ID,
    name: 'Pat Responder',
    role: 'responder',
    email: 'pat@example.com',
    isLead: false,
    ...overrides,
  };
}

function createFakeTeamsRepository() {
  const client = { name: 'transaction-client' };
  const state = {
    venue: { id: VENUE_A.id, isActive: true },
    team: makeTeam(),
    listRows: [makeTeam()],
    members: [
      makeMember({
        id: OTHER_USER_ID,
        name: 'Morgan Manager',
        role: 'manager',
        email: 'manager@example.com',
      }),
      makeMember(),
    ],
    membership: null,
    countedMembership: makeMember(),
    eligibleUser: {
      id: USER_ID,
      name: 'Pat Responder',
      email: 'pat@example.com',
      role: 'responder',
      isActive: true,
      inVenue: true,
    },
    userExists: true,
    clearedLeadIds: [],
    removeResult: { userId: USER_ID, isLead: false },
    audits: [],
  };

  function findTeamForVenue({ venueId, teamId }) {
    if (
      !state.team ||
      state.team.venueId !== venueId ||
      state.team.id !== teamId
    ) {
      return null;
    }

    return state.team;
  }

  const repository = {
    withTransaction: vi.fn(async (fn) => fn(client)),
    findVenueForTeamRead: vi.fn(async () => state.venue),
    findVenueForTeamWrite: vi.fn(async () => state.venue),
    findTeamById: vi.fn(async ({ venueId, teamId }) =>
      findTeamForVenue({ venueId, teamId }),
    ),
    listTeams: vi.fn(async () => state.listRows),
    lockTeamForWrite: vi.fn(async ({ venueId, teamId }) =>
      findTeamForVenue({ venueId, teamId }),
    ),
    listTeamMembers: vi.fn(async () => state.members),
    findMembership: vi.fn(async () => state.membership),
    findCountedMembership: vi.fn(async () => state.countedMembership),
    lockUserForMembership: vi.fn(async () => (state.userExists ? USER_ID : null)),
    findEligibleUserForMembership: vi.fn(async () => state.eligibleUser),
    createTeam: vi.fn(async ({ venueId, name, type, isActive }) =>
      makeTeam({ venueId, name, type, isActive }),
    ),
    updateTeam: vi.fn(async ({ changes }) => ({
      ...state.team,
      ...changes,
      updatedAt: UPDATED_AT,
    })),
    insertTeamMember: vi.fn(async ({ userId, isLead }) => ({ userId, isLead })),
    clearTeamLead: vi.fn(async () => state.clearedLeadIds),
    setTeamMemberLead: vi.fn(async ({ userId, isLead }) => ({ userId, isLead })),
    deleteTeamMember: vi.fn(async () => state.removeResult),
    findUserForCleanup: vi.fn(async () => null),
    deleteTeamMembershipsForCleanup: vi.fn(async () => 0),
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

function createTeamRouteTestApp(fake = createFakeTeamsRepository()) {
  const { repository, state } = createFakeAuthRepository();
  const admin = makeRoleUser('admin', []);
  const manager = makeRoleUser('manager', [VENUE_A, VENUE_B]);
  const venueAManager = makeFakeUser({
    name: 'venue A manager',
    email: 'venue-a-manager@example.com',
    passwordHash,
    role: 'manager',
    mustChangePassword: false,
    venues: [VENUE_A],
  });
  const responder = makeRoleUser('responder', [VENUE_A, VENUE_B]);
  const reporter = makeRoleUser('reporter', [VENUE_A, VENUE_B]);
  state.users.push(admin, manager, venueAManager, responder, reporter);

  const teamsService = createTeamsService({ repository: fake.repository });
  const teamsController = createTeamsController({ teamsService });
  const { app } = createAuthTestApp({
    repository,
    dependencies: { teamsController },
    definitions: [...authRouteDefinitions, ...teamsRouteDefinitions],
  });

  return {
    app,
    fake,
    admin,
    manager,
    venueAManager,
    responder,
    reporter,
  };
}

function expectNoStore(response) {
  expect(response.headers['cache-control']).toBe('no-store');
}

function expectPublicTeamShape(team) {
  expect(Object.keys(team).sort()).toEqual([
    'createdAt',
    'id',
    'isActive',
    'name',
    'type',
    'updatedAt',
    'venueId',
  ]);
}

const TEAMS_PATH = `/venues/${VENUE_A.id}/teams`;
const TEAM_PATH = `${TEAMS_PATH}/${TEAM_ID}`;
const MEMBER_PATH = `${TEAM_PATH}/members/${USER_ID}`;

describe('teams routes', () => {
  it.each([
    ['post', TEAMS_PATH],
    ['get', TEAMS_PATH],
    ['get', TEAM_PATH],
    ['patch', TEAM_PATH],
    ['post', `${TEAM_PATH}/members`],
    ['patch', MEMBER_PATH],
    ['delete', MEMBER_PATH],
  ])('returns 401 for unauthenticated %s %s', async (method, path) => {
    const { app } = createTeamRouteTestApp();

    const response = await request(app)[method](path).send({});

    expect(response.status).toBe(401);
    expect(response.body.error).toMatchObject({ code: 'UNAUTHENTICATED' });
    expectNoStore(response);
  });

  it('forbids non-admin users from all team writes', async () => {
    const { app, fake, manager, responder, reporter } = createTeamRouteTestApp();

    for (const user of [manager, responder, reporter]) {
      const createdTeam = await request(app)
        .post(TEAMS_PATH)
        .set(authFor(user))
        .send({ name: 'Security South', type: 'security' });
      expect(createdTeam.status).toBe(403);
      expect(createdTeam.body.error).toMatchObject({ code: 'FORBIDDEN' });
      expectNoStore(createdTeam);

      const updatedTeam = await request(app)
        .patch(TEAM_PATH)
        .set(authFor(user))
        .send({ name: 'Security South' });
      expect(updatedTeam.status).toBe(403);
      expectNoStore(updatedTeam);

      const addedMember = await request(app)
        .post(`${TEAM_PATH}/members`)
        .set(authFor(user))
        .send({ userId: USER_ID });
      expect(addedMember.status).toBe(403);
      expectNoStore(addedMember);

      const updatedMember = await request(app)
        .patch(MEMBER_PATH)
        .set(authFor(user))
        .send({ isLead: true });
      expect(updatedMember.status).toBe(403);
      expectNoStore(updatedMember);

      const removedMember = await request(app)
        .delete(MEMBER_PATH)
        .set(authFor(user));
      expect(removedMember.status).toBe(403);
      expectNoStore(removedMember);
    }

    expect(fake.repository.createTeam).not.toHaveBeenCalled();
    expect(fake.repository.updateTeam).not.toHaveBeenCalled();
    expect(fake.repository.insertTeamMember).not.toHaveBeenCalled();
    expect(fake.repository.setTeamMemberLead).not.toHaveBeenCalled();
    expect(fake.repository.deleteTeamMember).not.toHaveBeenCalled();
  });

  it('allows non-admin users to list and read teams', async () => {
    const { app, manager, responder, reporter } = createTeamRouteTestApp();

    for (const user of [manager, responder, reporter]) {
      const listed = await request(app).get(TEAMS_PATH).set(authFor(user));
      expect(listed.status).toBe(200);
      expectNoStore(listed);

      const fetched = await request(app).get(TEAM_PATH).set(authFor(user));
      expect(fetched.status).toBe(200);
      expectNoStore(fetched);
    }
  });

  it('creates a team as admin and returns the public shape', async () => {
    const { app, fake, admin } = createTeamRouteTestApp();

    const response = await request(app)
      .post(TEAMS_PATH)
      .set(authFor(admin))
      .send({
        name: '  Security North  ',
        type: 'security',
      });

    expect(response.status).toBe(201);
    expect(response.body.team).toMatchObject({
      venueId: VENUE_A.id,
      name: 'Security North',
      type: 'security',
      isActive: true,
    });
    expectPublicTeamShape(response.body.team);
    expect(response.body.team).not.toHaveProperty('is_active');
    expectNoStore(response);
    expect(fake.repository.createTeam).toHaveBeenCalledWith(
      {
        scope: expect.objectContaining({ isGlobal: true }),
        venueId: VENUE_A.id,
        name: 'Security North',
        type: 'security',
        isActive: true,
      },
      expect.any(Object),
    );
    expect(fake.state.audits[0]).toMatchObject({
      actorId: admin.id,
      action: TEAM_AUDIT_ACTIONS.CREATED,
      entityType: 'team',
      entityId: TEAM_ID,
    });
  });

  it('lists teams with filters and returns the cursor shape', async () => {
    const { app, fake, manager } = createTeamRouteTestApp();

    const response = await request(app)
      .get(TEAMS_PATH)
      .set(authFor(manager))
      .query({ type: 'security', active: 'true', limit: '1' });

    expect(response.status).toBe(200);
    expect(response.body.nextCursor).toBeNull();
    expect(response.body.data).toHaveLength(1);
    expectPublicTeamShape(response.body.data[0]);
    expectNoStore(response);
    expect(fake.repository.listTeams).toHaveBeenCalledWith({
      scope: expect.objectContaining({
        isGlobal: false,
        venueIds: [VENUE_A.id, VENUE_B.id],
      }),
      venueId: VENUE_A.id,
      filters: { type: 'security', active: true },
      cursor: null,
      limit: 1,
    });
  });

  it('rejects active=false for a non-admin team list', async () => {
    const { app, fake, manager } = createTeamRouteTestApp();

    const response = await request(app)
      .get(TEAMS_PATH)
      .set(authFor(manager))
      .query({ active: 'false' });

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [
        {
          field: 'active',
          message: 'Non-admin users cannot list inactive teams.',
        },
      ],
    });
    expect(fake.repository.listTeams).not.toHaveBeenCalled();
    expectNoStore(response);
  });

  it('allows an admin to list inactive teams', async () => {
    const { app, fake, admin } = createTeamRouteTestApp();
    fake.state.listRows = [makeTeam({ isActive: false })];

    const response = await request(app)
      .get(TEAMS_PATH)
      .set(authFor(admin))
      .query({ active: 'false' });

    expect(response.status).toBe(200);
    expect(response.body.data[0]).toMatchObject({ isActive: false });
    expectNoStore(response);
    expect(fake.repository.listTeams).toHaveBeenCalledWith({
      scope: expect.objectContaining({ isGlobal: true, venueIds: [] }),
      venueId: VENUE_A.id,
      filters: { type: undefined, active: false },
      cursor: null,
      limit: 50,
    });
  });

  it('returns team members and hides email from responders and reporters', async () => {
    const { app, fake, admin, manager, responder, reporter } =
      createTeamRouteTestApp();

    const asManager = await request(app).get(TEAM_PATH).set(authFor(manager));
    expect(asManager.status).toBe(200);
    expect(asManager.body.team.members[0]).toMatchObject({
      id: OTHER_USER_ID,
      role: 'manager',
      email: 'manager@example.com',
    });
    expect(asManager.body.team.members[1]).toMatchObject({
      id: USER_ID,
      role: 'responder',
      email: 'pat@example.com',
    });
    expectNoStore(asManager);

    const asResponder = await request(app).get(TEAM_PATH).set(authFor(responder));
    expect(asResponder.status).toBe(200);
    expect(asResponder.body.team.members[0]).not.toHaveProperty('email');
    expect(asResponder.body.team.members[1]).not.toHaveProperty('email');

    const asReporter = await request(app).get(TEAM_PATH).set(authFor(reporter));
    expect(asReporter.status).toBe(200);
    expect(asReporter.body.team.members[0]).not.toHaveProperty('email');
    expect(asReporter.body.team.members[1]).not.toHaveProperty('email');

    const asAdmin = await request(app).get(TEAM_PATH).set(authFor(admin));
    expect(asAdmin.status).toBe(200);
    expect(fake.repository.findTeamById).toHaveBeenLastCalledWith({
      scope: expect.objectContaining({ isGlobal: true }),
      venueId: VENUE_A.id,
      teamId: TEAM_ID,
      includeInactive: true,
    });
  });

  it('updates and deactivates a team as admin', async () => {
    const { app, fake, admin } = createTeamRouteTestApp();

    const response = await request(app)
      .patch(TEAM_PATH)
      .set(authFor(admin))
      .send({ name: 'Security South', isActive: false });

    expect(response.status).toBe(200);
    expect(response.body.team).toMatchObject({
      name: 'Security South',
      isActive: false,
      updatedAt: UPDATED_AT.toISOString(),
    });
    expectPublicTeamShape(response.body.team);
    expectNoStore(response);
    expect(fake.state.audits[0]).toMatchObject({
      action: TEAM_AUDIT_ACTIONS.DEACTIVATED,
      entityId: TEAM_ID,
    });
  });

  it('adds a member as admin', async () => {
    const { app, fake, admin } = createTeamRouteTestApp();

    const response = await request(app)
      .post(`${TEAM_PATH}/members`)
      .set(authFor(admin))
      .send({ userId: USER_ID });

    expect(response.status).toBe(201);
    expect(response.body.member).toEqual({
      id: USER_ID,
      name: 'Pat Responder',
      role: 'responder',
      isLead: false,
      email: 'pat@example.com',
    });
    expectNoStore(response);
    expect(fake.repository.insertTeamMember).toHaveBeenCalledWith(
      {
        scope: expect.objectContaining({ isGlobal: true }),
        venueId: VENUE_A.id,
        teamId: TEAM_ID,
        userId: USER_ID,
        isLead: false,
      },
      expect.any(Object),
    );
    expect(fake.state.audits[0]).toMatchObject({
      action: TEAM_AUDIT_ACTIONS.MEMBER_ADDED,
      entityId: TEAM_ID,
    });
  });

  it('sets a member lead as admin', async () => {
    const { app, fake, admin } = createTeamRouteTestApp();
    fake.state.clearedLeadIds = [OTHER_USER_ID];

    const response = await request(app)
      .patch(MEMBER_PATH)
      .set(authFor(admin))
      .send({ isLead: true });

    expect(response.status).toBe(200);
    expect(response.body.member).toMatchObject({
      id: USER_ID,
      isLead: true,
      email: 'pat@example.com',
    });
    expectNoStore(response);
    expect(fake.repository.clearTeamLead).toHaveBeenCalled();
    expect(fake.repository.setTeamMemberLead).toHaveBeenCalledWith(
      {
        scope: expect.objectContaining({ isGlobal: true }),
        venueId: VENUE_A.id,
        teamId: TEAM_ID,
        userId: USER_ID,
        isLead: true,
      },
      expect.any(Object),
    );
    expect(fake.state.audits[0]).toMatchObject({
      action: TEAM_AUDIT_ACTIONS.LEAD_CHANGED,
      entityId: TEAM_ID,
    });
  });

  it('removes a member as admin with a 204 response', async () => {
    const { app, fake, admin } = createTeamRouteTestApp();
    fake.state.removeResult = { userId: USER_ID, isLead: true };

    const response = await request(app)
      .delete(MEMBER_PATH)
      .set(authFor(admin));

    expect(response.status).toBe(204);
    expect(response.text).toBe('');
    expectNoStore(response);
    expect(fake.repository.deleteTeamMember).toHaveBeenCalledWith(
      {
        scope: expect.objectContaining({ isGlobal: true }),
        venueId: VENUE_A.id,
        teamId: TEAM_ID,
        userId: USER_ID,
      },
      expect.any(Object),
    );
    expect(fake.state.audits[0]).toMatchObject({
      action: TEAM_AUDIT_ACTIONS.MEMBER_REMOVED,
      entityId: TEAM_ID,
    });
  });

  it('returns 404 for missing teams, venues and members', async () => {
    const missingTeam = createTeamRouteTestApp();
    missingTeam.fake.state.team = null;
    const teamResponse = await request(missingTeam.app)
      .get(TEAM_PATH)
      .set(authFor(missingTeam.manager));
    expect(teamResponse.status).toBe(404);
    expect(teamResponse.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expect(teamResponse.body.error.requestId).toEqual(expect.any(String));
    expectNoStore(teamResponse);

    const missingVenue = createTeamRouteTestApp();
    missingVenue.fake.state.venue = null;
    const venueResponse = await request(missingVenue.app)
      .get(TEAMS_PATH)
      .set(authFor(missingVenue.manager));
    expect(venueResponse.status).toBe(404);
    expect(venueResponse.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expectNoStore(venueResponse);

    const missingMember = createTeamRouteTestApp();
    missingMember.fake.state.countedMembership = null;
    const memberResponse = await request(missingMember.app)
      .patch(MEMBER_PATH)
      .set(authFor(missingMember.admin))
      .send({ isLead: true });
    expect(memberResponse.status).toBe(404);
    expect(memberResponse.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expectNoStore(memberResponse);
  });

  it('returns 404 for a venue B team requested under venue A', async () => {
    const { app, fake, admin, venueAManager } = createTeamRouteTestApp();
    fake.state.team = makeTeam({ venueId: VENUE_B.id });

    const managerGet = await request(app)
      .get(TEAM_PATH)
      .set(authFor(venueAManager));
    expect(managerGet.status).toBe(404);
    expect(managerGet.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expectNoStore(managerGet);

    const adminGet = await request(app).get(TEAM_PATH).set(authFor(admin));
    expect(adminGet.status).toBe(404);
    expect(adminGet.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expectNoStore(adminGet);

    const updated = await request(app)
      .patch(TEAM_PATH)
      .set(authFor(admin))
      .send({ name: 'Cross Venue' });
    expect(updated.status).toBe(404);
    expect(updated.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expectNoStore(updated);

    const addedMember = await request(app)
      .post(`${TEAM_PATH}/members`)
      .set(authFor(admin))
      .send({ userId: USER_ID });
    expect(addedMember.status).toBe(404);
    expect(addedMember.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expectNoStore(addedMember);

    const updatedMember = await request(app)
      .patch(MEMBER_PATH)
      .set(authFor(admin))
      .send({ isLead: true });
    expect(updatedMember.status).toBe(404);
    expect(updatedMember.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expectNoStore(updatedMember);

    const removedMember = await request(app)
      .delete(MEMBER_PATH)
      .set(authFor(admin));
    expect(removedMember.status).toBe(404);
    expect(removedMember.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expectNoStore(removedMember);

    expect(fake.repository.listTeamMembers).not.toHaveBeenCalled();
    expect(fake.repository.updateTeam).not.toHaveBeenCalled();
    expect(fake.repository.insertTeamMember).not.toHaveBeenCalled();
    expect(fake.repository.setTeamMemberLead).not.toHaveBeenCalled();
    expect(fake.repository.deleteTeamMember).not.toHaveBeenCalled();
  });

  it('rejects invalid ids, unknown fields, invalid values and empty patches', async () => {
    const { app, fake, admin, manager } = createTeamRouteTestApp();
    const privateValue = 'SHOULD_NOT_ECHO';

    const invalidVenue = await request(app)
      .get('/venues/not-a-uuid/teams')
      .set(authFor(admin));
    expect(invalidVenue.status).toBe(400);
    expect(invalidVenue.body.error.code).toBe('VALIDATION_ERROR');
    expectNoStore(invalidVenue);

    const invalidTeam = await request(app)
      .get(`${TEAMS_PATH}/not-a-uuid`)
      .set(authFor(admin));
    expect(invalidTeam.status).toBe(400);
    expect(invalidTeam.body.error.code).toBe('VALIDATION_ERROR');
    expectNoStore(invalidTeam);

    const invalidUser = await request(app)
      .patch(`${TEAM_PATH}/members/not-a-uuid`)
      .set(authFor(admin))
      .send({ isLead: true });
    expect(invalidUser.status).toBe(400);
    expect(invalidUser.body.error.code).toBe('VALIDATION_ERROR');
    expectNoStore(invalidUser);

    const unknown = await request(app)
      .post(TEAMS_PATH)
      .set(authFor(admin))
      .send({ name: 'Security South', type: 'security', secret: privateValue });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(unknown.body)).not.toContain(privateValue);
    expectNoStore(unknown);

    const invalidType = await request(app)
      .post(TEAMS_PATH)
      .set(authFor(admin))
      .send({ name: 'Security South', type: 'stage' });
    expect(invalidType.status).toBe(400);
    expect(invalidType.body.error.details).toContainEqual(
      expect.objectContaining({ field: 'type' }),
    );
    expectNoStore(invalidType);

    const emptyPatch = await request(app)
      .patch(TEAM_PATH)
      .set(authFor(admin))
      .send({});
    expect(emptyPatch.status).toBe(400);
    expect(emptyPatch.body.error.code).toBe('VALIDATION_ERROR');
    expectNoStore(emptyPatch);

    const emptyMemberPatch = await request(app)
      .patch(MEMBER_PATH)
      .set(authFor(admin))
      .send({});
    expect(emptyMemberPatch.status).toBe(400);
    expect(emptyMemberPatch.body.error.code).toBe('VALIDATION_ERROR');
    expectNoStore(emptyMemberPatch);

    const invalidActive = await request(app)
      .get(TEAMS_PATH)
      .set(authFor(manager))
      .query({ active: 'maybe' });
    expect(invalidActive.status).toBe(400);
    expect(invalidActive.body.error.code).toBe('VALIDATION_ERROR');
    expectNoStore(invalidActive);

    const invalidLimit = await request(app)
      .get(TEAMS_PATH)
      .set(authFor(manager))
      .query({ limit: '201' });
    expect(invalidLimit.status).toBe(400);
    expect(invalidLimit.body.error.code).toBe('VALIDATION_ERROR');
    expectNoStore(invalidLimit);

    expect(fake.repository.createTeam).not.toHaveBeenCalled();
    expect(fake.repository.updateTeam).not.toHaveBeenCalled();
    expect(fake.repository.insertTeamMember).not.toHaveBeenCalled();
  });
});
