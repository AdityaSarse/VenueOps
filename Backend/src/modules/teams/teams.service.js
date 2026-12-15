import { AppError } from '../../lib/errors.js';
import {
  AlreadyMemberError,
  TeamNameConflictError,
} from './teams.repository.js';

export const TEAM_AUDIT_ACTIONS = Object.freeze({
  CREATED: 'team.created',
  UPDATED: 'team.updated',
  DEACTIVATED: 'team.deactivated',
  REACTIVATED: 'team.reactivated',
  MEMBER_ADDED: 'team.member_added',
  MEMBER_REMOVED: 'team.member_removed',
  LEAD_CHANGED: 'team.lead_changed',
});

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CHANGED_FIELD_ORDER = Object.freeze(['name', 'type', 'isActive']);
const ELIGIBLE_ROLES = Object.freeze(['responder', 'manager']);

function teamNotFound() {
  return new AppError(404, 'NOT_FOUND', 'Team not found.');
}

function venueNotFound() {
  return new AppError(404, 'NOT_FOUND', 'Venue not found.');
}

function memberNotFound() {
  return new AppError(404, 'NOT_FOUND', 'Team member not found.');
}

function userNotFound() {
  return new AppError(404, 'NOT_FOUND', 'User not found.');
}

function nameTaken() {
  return new AppError(409, 'NAME_TAKEN', 'Team name already exists in this venue.');
}

function venueInactive() {
  return new AppError(409, 'VENUE_INACTIVE', 'The venue is inactive.');
}

function alreadyMember() {
  return new AppError(409, 'ALREADY_MEMBER', 'User is already a member of this team.');
}

function memberNotEligible() {
  return new AppError(409, 'MEMBER_NOT_ELIGIBLE', 'User is not eligible to join this team.');
}

function teamInactive() {
  return new AppError(409, 'MEMBER_NOT_ELIGIBLE', 'The team is inactive.');
}

function invalidCursor() {
  return new AppError(400, 'INVALID_CURSOR', 'Invalid cursor.');
}

function invalidActiveFilter() {
  return new AppError(400, 'VALIDATION_ERROR', 'Invalid query parameters.', [
    {
      field: 'active',
      message: 'Non-admin users cannot list inactive teams.',
    },
  ]);
}

function encodeCursor(team) {
  return Buffer.from(
    JSON.stringify({
      createdAt: new Date(team.createdAt).toISOString(),
      id: team.id,
    }),
    'utf8',
  ).toString('base64url');
}

function decodeCursor(cursor) {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      typeof parsed?.createdAt !== 'string' ||
      Number.isNaN(Date.parse(parsed.createdAt)) ||
      typeof parsed?.id !== 'string' ||
      !UUID_PATTERN.test(parsed.id)
    ) {
      throw invalidCursor();
    }

    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw invalidCursor();
  }
}

function toPublicTeam(team) {
  return {
    id: team.id,
    venueId: team.venueId,
    name: team.name,
    type: team.type,
    isActive: team.isActive,
    createdAt: team.createdAt,
    updatedAt: team.updatedAt,
  };
}

function teamSnapshot(team) {
  return {
    name: team.name,
    type: team.type,
    isActive: team.isActive,
  };
}

function toPublicMember(member, { includeEmail }) {
  const result = {
    id: member.id,
    name: member.name,
    role: member.role,
    isLead: member.isLead,
  };

  if (includeEmail) {
    result.email = member.email;
  }

  return result;
}

function changedFields(changes) {
  return CHANGED_FIELD_ORDER.filter((field) => Object.hasOwn(changes, field));
}

function canSeeMemberEmail(actorRole) {
  return actorRole === 'admin' || actorRole === 'manager';
}

export function createTeamsService({ repository }) {
  async function createTeam({ actorId, scope, venueId, input, ip }) {
    const name = String(input.name).trim();
    const isActive = input.isActive ?? true;

    try {
      const created = await repository.withTransaction(async (client) => {
        const venue = await repository.findVenueForTeamWrite(
          { scope, venueId },
          client,
        );
        if (!venue) {
          throw venueNotFound();
        }
        if (!venue.isActive) {
          throw venueInactive();
        }

        const team = await repository.createTeam(
          {
            scope,
            venueId,
            name,
            type: input.type,
            isActive,
          },
          client,
        );

        await repository.insertAuditLog(
          {
            actorId,
            action: TEAM_AUDIT_ACTIONS.CREATED,
            entityType: 'team',
            entityId: team.id,
            details: {
              changedFields: [...CHANGED_FIELD_ORDER],
              before: null,
              after: teamSnapshot(team),
            },
            ip,
          },
          client,
        );

        return team;
      });

      return toPublicTeam(created);
    } catch (error) {
      if (error instanceof TeamNameConflictError) {
        throw nameTaken();
      }
      throw error;
    }
  }

  async function listTeams({ scope, venueId, query }) {
    if (!scope.isGlobal && query.active === false) {
      throw invalidActiveFilter();
    }

    const venue = await repository.findVenueForTeamRead({ scope, venueId });
    if (!venue) {
      throw venueNotFound();
    }

    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const rows = await repository.listTeams({
      scope,
      venueId,
      filters: {
        type: query.type,
        active: scope.isGlobal ? query.active : true,
      },
      cursor,
      limit: query.limit,
    });

    const hasMore = rows.length > query.limit;
    const data = rows.slice(0, query.limit);
    const nextCursor = hasMore ? encodeCursor(data[data.length - 1]) : null;

    return {
      data: data.map(toPublicTeam),
      nextCursor,
    };
  }

  async function getTeam({ scope, venueId, teamId, actorRole }) {
    const team = await repository.findTeamById({
      scope,
      venueId,
      teamId,
      includeInactive: scope.isGlobal,
    });
    if (!team) {
      throw teamNotFound();
    }

    const members = await repository.listTeamMembers({
      scope,
      venueId,
      teamId,
    });
    const includeEmail = canSeeMemberEmail(actorRole);

    return {
      ...toPublicTeam(team),
      members: members.map((member) => toPublicMember(member, { includeEmail })),
    };
  }

  async function updateTeam({
    actorId,
    scope,
    venueId,
    teamId,
    input,
    ip,
  }) {
    try {
      const updated = await repository.withTransaction(async (client) => {
        const target = await repository.lockTeamForWrite(
          { scope, venueId, teamId },
          client,
        );
        if (!target) {
          throw teamNotFound();
        }

        const changes = {};

        if (Object.hasOwn(input, 'name')) {
          const name = String(input.name).trim();
          if (name !== target.name) {
            changes.name = name;
          }
        }

        if (Object.hasOwn(input, 'type') && input.type !== target.type) {
          changes.type = input.type;
        }

        if (Object.hasOwn(input, 'isActive') && input.isActive !== target.isActive) {
          changes.isActive = input.isActive;
        }

        const fields = changedFields(changes);
        if (fields.length === 0) {
          return target;
        }

        const team = await repository.updateTeam(
          { scope, venueId, teamId, changes },
          client,
        );
        if (!team) {
          throw teamNotFound();
        }

        const deactivating = changes.isActive === false && target.isActive === true;
        const reactivating = changes.isActive === true && target.isActive === false;
        const action = deactivating
          ? TEAM_AUDIT_ACTIONS.DEACTIVATED
          : reactivating
            ? TEAM_AUDIT_ACTIONS.REACTIVATED
            : TEAM_AUDIT_ACTIONS.UPDATED;

        await repository.insertAuditLog(
          {
            actorId,
            action,
            entityType: 'team',
            entityId: teamId,
            details: {
              changedFields: fields,
              before: teamSnapshot(target),
              after: teamSnapshot(team),
            },
            ip,
          },
          client,
        );

        return team;
      });

      return toPublicTeam(updated);
    } catch (error) {
      if (error instanceof TeamNameConflictError) {
        throw nameTaken();
      }
      throw error;
    }
  }

  async function addMember({
    actorId,
    actorRole,
    scope,
    venueId,
    teamId,
    input,
    ip,
  }) {
    const userId = input.userId;
    const isLead = input.isLead === true;

    try {
      const member = await repository.withTransaction(async (client) => {
        const team = await repository.lockTeamForWrite(
          { scope, venueId, teamId },
          client,
        );
        if (!team) {
          throw teamNotFound();
        }

        const existing = await repository.findMembership(
          { scope, venueId, teamId, userId },
          client,
        );
        if (existing) {
          throw alreadyMember();
        }

        if (!team.isActive) {
          throw teamInactive();
        }

        const user = await repository.findEligibleUserForMembership(
          { scope, venueId, userId },
          client,
        );
        if (!user) {
          throw userNotFound();
        }
        if (
          !user.isActive ||
          !user.inVenue ||
          !ELIGIBLE_ROLES.includes(user.role)
        ) {
          throw memberNotEligible();
        }

        let previousLeadUserId = null;
        if (isLead) {
          const previousLeadIds = await repository.clearTeamLead(
            { scope, venueId, teamId },
            client,
          );
          previousLeadUserId = previousLeadIds[0] ?? null;
        }

        const membership = await repository.insertTeamMember(
          {
            scope,
            venueId,
            teamId,
            userId,
            isLead,
          },
          client,
        );
        if (!membership) {
          throw new Error('Failed to add team member.');
        }

        await repository.insertAuditLog(
          {
            actorId,
            action: TEAM_AUDIT_ACTIONS.MEMBER_ADDED,
            entityType: 'team',
            entityId: teamId,
            details: {
              changedFields: ['members'],
              before: null,
              after: {
                userId,
                role: user.role,
                isLead,
              },
              previousLeadUserId,
            },
            ip,
          },
          client,
        );

        return {
          id: user.id,
          name: user.name,
          role: user.role,
          email: user.email,
          isLead,
        };
      });

      return toPublicMember(member, {
        includeEmail: canSeeMemberEmail(actorRole),
      });
    } catch (error) {
      if (error instanceof AlreadyMemberError) {
        throw alreadyMember();
      }
      throw error;
    }
  }

  async function updateMember({
    actorId,
    actorRole,
    scope,
    venueId,
    teamId,
    userId,
    input,
    ip,
  }) {
    const updated = await repository.withTransaction(async (client) => {
      const team = await repository.lockTeamForWrite(
        { scope, venueId, teamId },
        client,
      );
      if (!team) {
        throw teamNotFound();
      }

      const userExists = await repository.lockUserForMembership(
        { userId },
        client,
      );
      if (!userExists) {
        throw memberNotFound();
      }

      const target = await repository.findCountedMembership(
        { scope, venueId, teamId, userId },
        client,
      );
      if (!target) {
        throw memberNotFound();
      }

      if (target.isLead === input.isLead) {
        return target;
      }

      const previousLeadUserId = input.isLead
        ? ((await repository.clearTeamLead(
            { scope, venueId, teamId },
            client,
          ))[0] ?? null)
        : userId;

      const lead = await repository.setTeamMemberLead(
        { scope, venueId, teamId, userId, isLead: input.isLead },
        client,
      );
      if (!lead) {
        throw memberNotFound();
      }

      await repository.insertAuditLog(
        {
          actorId,
          action: TEAM_AUDIT_ACTIONS.LEAD_CHANGED,
          entityType: 'team',
          entityId: teamId,
          details: {
            changedFields: ['isLead'],
            userId,
            before: {
              userId,
              isLead: target.isLead,
            },
            after: {
              userId,
              isLead: input.isLead,
            },
            previousLeadUserId,
            newLeadUserId: input.isLead ? userId : null,
          },
          ip,
        },
        client,
      );

      return { ...target, isLead: input.isLead };
    });

    return toPublicMember(updated, {
      includeEmail: canSeeMemberEmail(actorRole),
    });
  }

  async function removeMember({
    actorId,
    scope,
    venueId,
    teamId,
    userId,
    ip,
  }) {
    await repository.withTransaction(async (client) => {
      const team = await repository.lockTeamForWrite(
        { scope, venueId, teamId },
        client,
      );
      if (!team) {
        throw teamNotFound();
      }

      const userExists = await repository.lockUserForMembership(
        { userId },
        client,
      );
      if (!userExists) {
        throw memberNotFound();
      }

      const removed = await repository.deleteTeamMember(
        { scope, venueId, teamId, userId },
        client,
      );
      if (!removed) {
        throw memberNotFound();
      }

      await repository.insertAuditLog(
        {
          actorId,
          action: TEAM_AUDIT_ACTIONS.MEMBER_REMOVED,
          entityType: 'team',
          entityId: teamId,
          details: {
            changedFields: ['members'],
            before: {
              userId,
              isLead: removed.isLead,
            },
            after: null,
          },
          ip,
        },
        client,
      );
    });
  }

  async function cleanupUserTeamMemberships({
    db,
    userId,
    removedVenueIds = [],
  }) {
    const user = await repository.findUserForCleanup(userId, db);
    if (!user) {
      return;
    }

    const ineligible = !user.isActive || !ELIGIBLE_ROLES.includes(user.role);
    const venueIds = [...new Set(removedVenueIds)].sort();

    if (!ineligible && venueIds.length === 0) {
      return;
    }

    await repository.deleteTeamMembershipsForCleanup(
      {
        userId,
        deleteAll: ineligible,
        removedVenueIds: venueIds,
      },
      db,
    );
  }

  return {
    createTeam,
    listTeams,
    getTeam,
    updateTeam,
    addMember,
    updateMember,
    removeMember,
    cleanupUserTeamMemberships,
  };
}
