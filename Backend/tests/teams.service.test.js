import { describe, expect, it, vi } from 'vitest';

import { createVenueScope } from '../src/lib/venueScope.js';
import {
  AlreadyMemberError,
  TeamNameConflictError,
} from '../src/modules/teams/teams.repository.js';
import {
  TEAM_AUDIT_ACTIONS,
  createTeamsService,
} from '../src/modules/teams/teams.service.js';

const ACTOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VENUE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_VENUE_ID = '22222222-2222-4222-8222-222222222222';
const TEAM_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_TEAM_ID = '44444444-4444-4444-8444-444444444444';
const USER_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_USER_ID = '66666666-6666-4666-8666-666666666666';
const IP = '127.0.0.1';
const CREATED_AT = new Date('2026-12-15T10:00:00.000Z');
const UPDATED_AT = new Date('2026-12-15T10:05:00.000Z');

const ADMIN_SCOPE = createVenueScope({ role: 'admin' });
const MANAGER_SCOPE = createVenueScope({ role: 'manager', venueIds: [VENUE_ID] });

function makeTeam(overrides = {}) {
  return {
    id: TEAM_ID,
    venueId: VENUE_ID,
    name: 'Security North',
    type: 'security',
    isActive: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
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

function createFakeRepository() {
  const client = { name: 'transaction-client' };
  const state = {
    venue: { id: VENUE_ID, isActive: true },
    team: makeTeam(),
    listRows: [],
    members: [],
    membership: null,
    countedMembership: null,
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
    cleanupUser: { id: USER_ID, role: 'manager', isActive: true },
    cleanupDeletedCount: 1,
    createError: null,
    updateError: null,
    insertError: null,
    created: null,
    updated: null,
    audits: [],
  };

  const repository = {
    withTransaction: vi.fn(async (fn) => fn(client)),
    findVenueForTeamRead: vi.fn(async () => state.venue),
    findVenueForTeamWrite: vi.fn(async () => state.venue),
    findTeamById: vi.fn(async () => state.team),
    listTeams: vi.fn(async () => state.listRows),
    lockTeamForWrite: vi.fn(async () => state.team),
    listTeamMembers: vi.fn(async () => state.members),
    findMembership: vi.fn(async () => state.membership),
    findCountedMembership: vi.fn(async () => state.countedMembership),
    lockUserForMembership: vi.fn(async () => (state.userExists ? USER_ID : null)),
    findEligibleUserForMembership: vi.fn(async () => state.eligibleUser),
    createTeam: vi.fn(async ({ venueId, name, type, isActive }) => {
      if (state.createError) {
        throw state.createError;
      }
      state.created = makeTeam({ venueId, name, type, isActive });
      return state.created;
    }),
    updateTeam: vi.fn(async ({ changes }) => {
      if (state.updateError) {
        throw state.updateError;
      }
      state.updated = {
        ...state.team,
        ...changes,
        updatedAt: UPDATED_AT,
      };
      return state.updated;
    }),
    insertTeamMember: vi.fn(async ({ userId, isLead }) => {
      if (state.insertError) {
        throw state.insertError;
      }
      return { userId, isLead };
    }),
    clearTeamLead: vi.fn(async () => state.clearedLeadIds),
    setTeamMemberLead: vi.fn(async ({ userId, isLead }) => ({ userId, isLead })),
    deleteTeamMember: vi.fn(async () => state.removeResult),
    findUserForCleanup: vi.fn(async () => state.cleanupUser),
    deleteTeamMembershipsForCleanup: vi.fn(async () => state.cleanupDeletedCount),
    insertAuditLog: vi.fn(async (entry) => {
      state.audits.push(entry);
      return 'audit-1';
    }),
  };

  return { repository, state, client };
}

describe('teams service', () => {
  it('creates a team in an active venue and audits the creation', async () => {
    const { repository, state, client } = createFakeRepository();
    const service = createTeamsService({ repository });

    const team = await service.createTeam({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      input: {
        name: '  Security North  ',
        type: 'security',
      },
      ip: IP,
    });

    expect(team).toEqual(makeTeam());
    expect(repository.findVenueForTeamWrite).toHaveBeenCalledWith(
      { scope: ADMIN_SCOPE, venueId: VENUE_ID },
      client,
    );
    expect(repository.createTeam).toHaveBeenCalledWith(
      {
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        name: 'Security North',
        type: 'security',
        isActive: true,
      },
      client,
    );
    expect(state.audits).toEqual([
      {
        actorId: ACTOR_ID,
        action: TEAM_AUDIT_ACTIONS.CREATED,
        entityType: 'team',
        entityId: TEAM_ID,
        details: {
          changedFields: ['name', 'type', 'isActive'],
          before: null,
          after: {
            name: 'Security North',
            type: 'security',
            isActive: true,
          },
        },
        ip: IP,
      },
    ]);
  });

  it('rejects creation when the venue is missing or inactive', async () => {
    const missing = createFakeRepository();
    missing.state.venue = null;
    const missingService = createTeamsService({ repository: missing.repository });

    await expect(
      missingService.createTeam({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        input: { name: 'Security North', type: 'security' },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(missing.repository.createTeam).not.toHaveBeenCalled();

    const inactive = createFakeRepository();
    inactive.state.venue = { id: VENUE_ID, isActive: false };
    const inactiveService = createTeamsService({
      repository: inactive.repository,
    });

    await expect(
      inactiveService.createTeam({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        input: { name: 'Security North', type: 'security' },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'VENUE_INACTIVE' });
    expect(inactive.repository.createTeam).not.toHaveBeenCalled();
  });

  it('maps a team name conflict to NAME_TAKEN', async () => {
    const { repository, state } = createFakeRepository();
    state.createError = new TeamNameConflictError();
    const service = createTeamsService({ repository });

    await expect(
      service.createTeam({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        input: { name: 'Security North', type: 'security' },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'NAME_TAKEN' });
    expect(state.audits).toHaveLength(0);
  });

  it('lists active teams for non-admin users and defaults the filter', async () => {
    const { repository, state } = createFakeRepository();
    state.listRows = [makeTeam()];
    const service = createTeamsService({ repository });

    const result = await service.listTeams({
      scope: MANAGER_SCOPE,
      venueId: VENUE_ID,
      query: { limit: 50 },
    });

    expect(result).toEqual({
      data: [makeTeam()],
      nextCursor: null,
    });
    expect(repository.findVenueForTeamRead).toHaveBeenCalledWith({
      scope: MANAGER_SCOPE,
      venueId: VENUE_ID,
    });
    expect(repository.listTeams).toHaveBeenCalledWith({
      scope: MANAGER_SCOPE,
      venueId: VENUE_ID,
      filters: {
        type: undefined,
        active: true,
      },
      cursor: null,
      limit: 50,
    });
  });

  it('lists inactive teams for admins and returns a cursor', async () => {
    const { repository, state } = createFakeRepository();
    state.listRows = [
      makeTeam(),
      makeTeam({
        id: OTHER_TEAM_ID,
        createdAt: new Date('2026-12-14T10:00:00.000Z'),
      }),
    ];
    const service = createTeamsService({ repository });

    const first = await service.listTeams({
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      query: { active: false, type: 'security', limit: 1 },
    });

    expect(first.data).toEqual([makeTeam()]);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(repository.listTeams).toHaveBeenCalledWith({
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      filters: {
        type: 'security',
        active: false,
      },
      cursor: null,
      limit: 1,
    });

    const second = await service.listTeams({
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      query: {
        active: false,
        type: 'security',
        limit: 1,
        cursor: first.nextCursor,
      },
    });
    expect(second.data).toEqual([makeTeam()]);
    expect(repository.listTeams).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cursor: {
          createdAt: CREATED_AT.toISOString(),
          id: TEAM_ID,
        },
      }),
    );
  });

  it('rejects inactive listing for non-admins and invalid cursors', async () => {
    const { repository } = createFakeRepository();
    const service = createTeamsService({ repository });

    await expect(
      service.listTeams({
        scope: MANAGER_SCOPE,
        venueId: VENUE_ID,
        query: { active: false, limit: 50 },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(repository.findVenueForTeamRead).not.toHaveBeenCalled();

    await expect(
      service.listTeams({
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        query: { limit: 50, cursor: 'not-a-cursor' },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_CURSOR' });
  });

  it('returns a team with members and filters member email by role', async () => {
    const { repository, state } = createFakeRepository();
    state.members = [
      makeMember({ role: 'manager', id: OTHER_USER_ID, email: 'manager@example.com' }),
      makeMember(),
    ];
    const service = createTeamsService({ repository });

    const asManager = await service.getTeam({
      scope: MANAGER_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      actorRole: 'manager',
    });
    expect(asManager.members).toEqual([
      {
        id: OTHER_USER_ID,
        name: 'Pat Responder',
        role: 'manager',
        isLead: false,
        email: 'manager@example.com',
      },
      {
        id: USER_ID,
        name: 'Pat Responder',
        role: 'responder',
        isLead: false,
        email: 'pat@example.com',
      },
    ]);

    const asReporter = await service.getTeam({
      scope: MANAGER_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      actorRole: 'reporter',
    });
    expect(asReporter.members[0]).not.toHaveProperty('email');

    await service.getTeam({
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      actorRole: 'admin',
    });
    expect(repository.findTeamById).toHaveBeenLastCalledWith({
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      includeInactive: true,
    });
  });

  it('rejects a missing team', async () => {
    const { repository, state } = createFakeRepository();
    state.team = null;
    const service = createTeamsService({ repository });

    await expect(
      service.getTeam({
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        actorRole: 'admin',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(repository.listTeamMembers).not.toHaveBeenCalled();
  });

  it('does not audit an update with no changes', async () => {
    const { repository, state } = createFakeRepository();
    const service = createTeamsService({ repository });

    const team = await service.updateTeam({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      input: {
        name: 'Security North',
        type: 'security',
        isActive: true,
      },
      ip: IP,
    });

    expect(team).toEqual(makeTeam());
    expect(repository.updateTeam).not.toHaveBeenCalled();
    expect(state.audits).toHaveLength(0);
  });

  it('updates and deactivates a team with a deactivation audit', async () => {
    const { repository, state, client } = createFakeRepository();
    const service = createTeamsService({ repository });

    const team = await service.updateTeam({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      input: {
        name: '  Security South  ',
        isActive: false,
      },
      ip: IP,
    });

    expect(team).toEqual(
      makeTeam({
        name: 'Security South',
        isActive: false,
        updatedAt: UPDATED_AT,
      }),
    );
    expect(repository.updateTeam).toHaveBeenCalledWith(
      {
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        changes: {
          name: 'Security South',
          isActive: false,
        },
      },
      client,
    );
    expect(state.audits).toEqual([
      {
        actorId: ACTOR_ID,
        action: TEAM_AUDIT_ACTIONS.DEACTIVATED,
        entityType: 'team',
        entityId: TEAM_ID,
        details: {
          changedFields: ['name', 'isActive'],
          before: {
            name: 'Security North',
            type: 'security',
            isActive: true,
          },
          after: {
            name: 'Security South',
            type: 'security',
            isActive: false,
          },
        },
        ip: IP,
      },
    ]);
  });

  it('reactivates a team with a reactivation audit', async () => {
    const { repository, state } = createFakeRepository();
    state.team = makeTeam({ isActive: false });
    const service = createTeamsService({ repository });

    const team = await service.updateTeam({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      input: { isActive: true },
      ip: IP,
    });

    expect(team).toEqual(makeTeam({ updatedAt: UPDATED_AT }));
    expect(state.audits[0]).toMatchObject({
      action: TEAM_AUDIT_ACTIONS.REACTIVATED,
      details: {
        changedFields: ['isActive'],
        before: { isActive: false },
        after: { isActive: true },
      },
    });
  });

  it('maps an update name conflict to NAME_TAKEN', async () => {
    const { repository, state } = createFakeRepository();
    state.updateError = new TeamNameConflictError();
    const service = createTeamsService({ repository });

    await expect(
      service.updateTeam({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        input: { name: 'Security South' },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'NAME_TAKEN' });
  });

  it('adds a member and audits the membership', async () => {
    const { repository, state, client } = createFakeRepository();
    const service = createTeamsService({ repository });

    const member = await service.addMember({
      actorId: ACTOR_ID,
      actorRole: 'admin',
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      input: { userId: USER_ID },
      ip: IP,
    });

    expect(member).toEqual(makeMember());
    expect(repository.lockTeamForWrite.mock.invocationCallOrder[0]).toBeLessThan(
      repository.findEligibleUserForMembership.mock.invocationCallOrder[0],
    );
    expect(repository.insertTeamMember).toHaveBeenCalledWith(
      {
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: USER_ID,
        isLead: false,
      },
      client,
    );
    expect(repository.clearTeamLead).not.toHaveBeenCalled();
    expect(state.audits).toEqual([
      {
        actorId: ACTOR_ID,
        action: TEAM_AUDIT_ACTIONS.MEMBER_ADDED,
        entityType: 'team',
        entityId: TEAM_ID,
        details: {
          changedFields: ['members'],
          before: null,
          after: {
            userId: USER_ID,
            role: 'responder',
            isLead: false,
          },
          previousLeadUserId: null,
        },
        ip: IP,
      },
    ]);
  });

  it('clears the previous lead before adding a new lead', async () => {
    const { repository, state } = createFakeRepository();
    state.clearedLeadIds = [OTHER_USER_ID];
    const service = createTeamsService({ repository });

    await service.addMember({
      actorId: ACTOR_ID,
      actorRole: 'admin',
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      input: { userId: USER_ID, isLead: true },
      ip: IP,
    });

    expect(repository.clearTeamLead).toHaveBeenCalledWith(
      { scope: ADMIN_SCOPE, venueId: VENUE_ID, teamId: TEAM_ID },
      expect.any(Object),
    );
    expect(repository.clearTeamLead.mock.invocationCallOrder[0]).toBeLessThan(
      repository.insertTeamMember.mock.invocationCallOrder[0],
    );
    expect(state.audits[0].details.previousLeadUserId).toBe(OTHER_USER_ID);
    expect(state.audits[0].details.after.isLead).toBe(true);
  });

  it('rejects adding to an inactive team or adding an existing member', async () => {
    const inactive = createFakeRepository();
    inactive.state.team = makeTeam({ isActive: false });
    const inactiveService = createTeamsService({
      repository: inactive.repository,
    });

    await expect(
      inactiveService.addMember({
        actorId: ACTOR_ID,
        actorRole: 'admin',
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        input: { userId: USER_ID },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'MEMBER_NOT_ELIGIBLE' });
    expect(inactive.repository.insertTeamMember).not.toHaveBeenCalled();

    const existing = createFakeRepository();
    existing.state.membership = { userId: USER_ID, isLead: false };
    const existingService = createTeamsService({
      repository: existing.repository,
    });

    await expect(
      existingService.addMember({
        actorId: ACTOR_ID,
        actorRole: 'admin',
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        input: { userId: USER_ID },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'ALREADY_MEMBER' });
    expect(existing.repository.insertTeamMember).not.toHaveBeenCalled();
  });

  it('rejects missing or ineligible users and insert races', async () => {
    const missing = createFakeRepository();
    missing.state.eligibleUser = null;
    const missingService = createTeamsService({ repository: missing.repository });

    await expect(
      missingService.addMember({
        actorId: ACTOR_ID,
        actorRole: 'admin',
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        input: { userId: USER_ID },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    for (const eligibleUser of [
      { ...makeMember(), isActive: false, inVenue: true },
      { ...makeMember(), isActive: true, inVenue: false },
      { ...makeMember(), role: 'reporter', isActive: true, inVenue: true },
    ]) {
      const ineligible = createFakeRepository();
      ineligible.state.eligibleUser = eligibleUser;
      const service = createTeamsService({ repository: ineligible.repository });

      await expect(
        service.addMember({
          actorId: ACTOR_ID,
          actorRole: 'admin',
          scope: ADMIN_SCOPE,
          venueId: VENUE_ID,
          teamId: TEAM_ID,
          input: { userId: USER_ID },
          ip: IP,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'MEMBER_NOT_ELIGIBLE' });
    }

    const raced = createFakeRepository();
    raced.state.insertError = new AlreadyMemberError();
    const racedService = createTeamsService({ repository: raced.repository });

    await expect(
      racedService.addMember({
        actorId: ACTOR_ID,
        actorRole: 'admin',
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        input: { userId: USER_ID },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'ALREADY_MEMBER' });
  });

  it('sets a new lead and audits the lead change', async () => {
    const { repository, state } = createFakeRepository();
    state.countedMembership = makeMember();
    state.clearedLeadIds = [OTHER_USER_ID];
    const service = createTeamsService({ repository });

    const member = await service.updateMember({
      actorId: ACTOR_ID,
      actorRole: 'admin',
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      userId: USER_ID,
      input: { isLead: true },
      ip: IP,
    });

    expect(member).toEqual(makeMember({ isLead: true }));
    expect(repository.lockTeamForWrite.mock.invocationCallOrder[0]).toBeLessThan(
      repository.lockUserForMembership.mock.invocationCallOrder[0],
    );
    expect(repository.lockUserForMembership.mock.invocationCallOrder[0]).toBeLessThan(
      repository.findCountedMembership.mock.invocationCallOrder[0],
    );
    expect(repository.clearTeamLead).toHaveBeenCalled();
    expect(repository.setTeamMemberLead).toHaveBeenCalledWith(
      {
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: USER_ID,
        isLead: true,
      },
      expect.any(Object),
    );
    expect(state.audits).toEqual([
      {
        actorId: ACTOR_ID,
        action: TEAM_AUDIT_ACTIONS.LEAD_CHANGED,
        entityType: 'team',
        entityId: TEAM_ID,
        details: {
          changedFields: ['isLead'],
          userId: USER_ID,
          before: {
            userId: USER_ID,
            isLead: false,
          },
          after: {
            userId: USER_ID,
            isLead: true,
          },
          previousLeadUserId: OTHER_USER_ID,
          newLeadUserId: USER_ID,
        },
        ip: IP,
      },
    ]);
  });

  it('clears lead without clearing other leads and audits the change', async () => {
    const { repository, state } = createFakeRepository();
    state.countedMembership = makeMember({ isLead: true });
    const service = createTeamsService({ repository });

    const member = await service.updateMember({
      actorId: ACTOR_ID,
      actorRole: 'admin',
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      userId: USER_ID,
      input: { isLead: false },
      ip: IP,
    });

    expect(member).toEqual(makeMember({ isLead: false }));
    expect(repository.clearTeamLead).not.toHaveBeenCalled();
    expect(repository.setTeamMemberLead).toHaveBeenCalledWith(
      {
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: USER_ID,
        isLead: false,
      },
      expect.any(Object),
    );
    expect(state.audits[0].details).toEqual({
      changedFields: ['isLead'],
      userId: USER_ID,
      before: {
        userId: USER_ID,
        isLead: true,
      },
      after: {
        userId: USER_ID,
        isLead: false,
      },
      previousLeadUserId: USER_ID,
      newLeadUserId: null,
    });
  });

  it('does not audit an unchanged member and rejects missing members', async () => {
    const unchanged = createFakeRepository();
    unchanged.state.countedMembership = makeMember({ isLead: true });
    const unchangedService = createTeamsService({
      repository: unchanged.repository,
    });

    const member = await unchangedService.updateMember({
      actorId: ACTOR_ID,
      actorRole: 'reporter',
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      userId: USER_ID,
      input: { isLead: true },
      ip: IP,
    });
    expect(member).toEqual({
      id: USER_ID,
      name: 'Pat Responder',
      role: 'responder',
      isLead: true,
    });
    expect(unchanged.repository.setTeamMemberLead).not.toHaveBeenCalled();
    expect(unchanged.state.audits).toHaveLength(0);

    const missing = createFakeRepository();
    missing.state.countedMembership = null;
    const missingService = createTeamsService({ repository: missing.repository });

    await expect(
      missingService.updateMember({
        actorId: ACTOR_ID,
        actorRole: 'admin',
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: USER_ID,
        input: { isLead: true },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('rejects member updates when the team or user is missing', async () => {
    const noTeam = createFakeRepository();
    noTeam.state.team = null;
    const noTeamService = createTeamsService({ repository: noTeam.repository });

    await expect(
      noTeamService.updateMember({
        actorId: ACTOR_ID,
        actorRole: 'admin',
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: USER_ID,
        input: { isLead: true },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    const noUser = createFakeRepository();
    noUser.state.userExists = false;
    const noUserService = createTeamsService({ repository: noUser.repository });

    await expect(
      noUserService.updateMember({
        actorId: ACTOR_ID,
        actorRole: 'admin',
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: USER_ID,
        input: { isLead: true },
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('removes a member and audits the removal', async () => {
    const { repository, state, client } = createFakeRepository();
    state.removeResult = { userId: USER_ID, isLead: true };
    const service = createTeamsService({ repository });

    await service.removeMember({
      actorId: ACTOR_ID,
      scope: ADMIN_SCOPE,
      venueId: VENUE_ID,
      teamId: TEAM_ID,
      userId: USER_ID,
      ip: IP,
    });

    expect(repository.deleteTeamMember).toHaveBeenCalledWith(
      {
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: USER_ID,
      },
      client,
    );
    expect(state.audits).toEqual([
      {
        actorId: ACTOR_ID,
        action: TEAM_AUDIT_ACTIONS.MEMBER_REMOVED,
        entityType: 'team',
        entityId: TEAM_ID,
        details: {
          changedFields: ['members'],
          before: {
            userId: USER_ID,
            isLead: true,
          },
          after: null,
        },
        ip: IP,
      },
    ]);
  });

  it('rejects removing a missing member or from a missing team', async () => {
    const missingMember = createFakeRepository();
    missingMember.state.removeResult = null;
    const missingMemberService = createTeamsService({
      repository: missingMember.repository,
    });

    await expect(
      missingMemberService.removeMember({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: USER_ID,
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    const missingTeam = createFakeRepository();
    missingTeam.state.team = null;
    const missingTeamService = createTeamsService({
      repository: missingTeam.repository,
    });

    await expect(
      missingTeamService.removeMember({
        actorId: ACTOR_ID,
        scope: ADMIN_SCOPE,
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: USER_ID,
        ip: IP,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('deletes all memberships when the final user is ineligible', async () => {
    for (const cleanupUser of [
      { id: USER_ID, role: 'admin', isActive: true },
      { id: USER_ID, role: 'manager', isActive: false },
      { id: USER_ID, role: 'reporter', isActive: true },
    ]) {
      const { repository, state } = createFakeRepository();
      state.cleanupUser = cleanupUser;
      const service = createTeamsService({ repository });
      const db = { name: 'cleanup-client' };

      await service.cleanupUserTeamMemberships({
        db,
        userId: USER_ID,
        removedVenueIds: [VENUE_ID],
      });

      expect(repository.findUserForCleanup).toHaveBeenCalledWith(USER_ID, db);
      expect(repository.deleteTeamMembershipsForCleanup).toHaveBeenCalledWith(
        {
          userId: USER_ID,
          deleteAll: true,
          removedVenueIds: [VENUE_ID],
        },
        db,
      );
    }
  });

  it('deletes only memberships for removed venues for an eligible user', async () => {
    const { repository, state } = createFakeRepository();
    state.cleanupUser = { id: USER_ID, role: 'responder', isActive: true };
    const service = createTeamsService({ repository });
    const db = { name: 'cleanup-client' };

    await service.cleanupUserTeamMemberships({
      db,
      userId: USER_ID,
      removedVenueIds: [OTHER_VENUE_ID, VENUE_ID, OTHER_VENUE_ID],
    });

    expect(repository.deleteTeamMembershipsForCleanup).toHaveBeenCalledWith(
      {
        userId: USER_ID,
        deleteAll: false,
        removedVenueIds: [VENUE_ID, OTHER_VENUE_ID].sort(),
      },
      db,
    );
  });

  it('skips cleanup for eligible users with no removed venues or missing users', async () => {
    const eligible = createFakeRepository();
    eligible.state.cleanupUser = { id: USER_ID, role: 'manager', isActive: true };
    const eligibleService = createTeamsService({
      repository: eligible.repository,
    });

    await eligibleService.cleanupUserTeamMemberships({
      db: { name: 'cleanup-client' },
      userId: USER_ID,
      removedVenueIds: [],
    });
    expect(eligible.repository.deleteTeamMembershipsForCleanup).not.toHaveBeenCalled();

    const missing = createFakeRepository();
    missing.state.cleanupUser = null;
    const missingService = createTeamsService({ repository: missing.repository });

    await missingService.cleanupUserTeamMemberships({
      db: { name: 'cleanup-client' },
      userId: USER_ID,
      removedVenueIds: [VENUE_ID],
    });
    expect(missing.repository.deleteTeamMembershipsForCleanup).not.toHaveBeenCalled();
  });
});
