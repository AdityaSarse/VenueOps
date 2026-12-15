import { AppError } from '../../lib/errors.js';
import { EmailConflictError } from './users.repository.js';

export const USER_AUDIT_ACTIONS = Object.freeze({
  CREATED: 'user.created',
  UPDATED: 'user.updated',
  PASSWORD_RESET: 'user.password_reset',
});

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

function uniqueVenueIds(venueIds) {
  return [...new Set(venueIds ?? [])].sort();
}

function toPublicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    mustChangePassword: user.mustChangePassword,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    venues: (user.venues ?? []).map((venue) => ({
      id: venue.id,
      name: venue.name,
    })),
  };
}

function emailConflict() {
  return new AppError(409, 'EMAIL_CONFLICT', 'Email already exists.');
}

function userNotFound() {
  return new AppError(404, 'USER_NOT_FOUND', 'User not found.');
}

function cannotModifySelf() {
  return new AppError(
    409,
    'CANNOT_MODIFY_SELF',
    'Admins cannot deactivate or demote their own account.',
  );
}

function lastAdmin() {
  return new AppError(409, 'LAST_ADMIN', 'At least one active admin is required.');
}

function venueRequired() {
  return new AppError(
    400,
    'VENUE_REQUIRED',
    'At least one active venue is required for non-admin users.',
  );
}

function invalidVenues() {
  return new AppError(400, 'INVALID_VENUES', 'One or more venues are invalid or inactive.');
}

function invalidCursor() {
  return new AppError(400, 'INVALID_CURSOR', 'Invalid cursor.');
}

function concurrentUpdate() {
  return new AppError(
    409,
    'CONCURRENT_UPDATE',
    'Concurrent update conflict. Please retry.',
    { retryable: true },
  );
}

function encodeCursor(user) {
  return Buffer.from(
    JSON.stringify({
      createdAt: new Date(user.createdAt).toISOString(),
      id: user.id,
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

export function createUsersService({
  repository,
  password,
  onTeamMembershipCleanup = async () => {},
  now = () => new Date(),
}) {
  async function withTransaction(fn) {
    try {
      return await repository.withTransaction(fn);
    } catch (error) {
      if (error?.code === '40P01' || error?.code === '40001') {
        throw concurrentUpdate();
      }
      throw error;
    }
  }

  async function createUser({ actorId, input, ip }) {
    const email = normalizeEmail(input.email);
    const existing = await repository.findUserByEmail(email);
    if (existing) {
      throw emailConflict();
    }

    const temporaryPassword = password.generateTemporaryPassword(email);
    const passwordHash = await password.hashPassword(temporaryPassword);
    const venueIds = uniqueVenueIds(input.venueIds);

    try {
      const user = await withTransaction(async (client) => {
        const activeVenueIds = await repository.findActiveVenueIds(venueIds, client);
        if (activeVenueIds.length !== venueIds.length) {
          throw invalidVenues();
        }

        if (input.role !== 'admin' && venueIds.length === 0) {
          throw venueRequired();
        }

        const created = await repository.createUser(
          {
            name: input.name,
            email,
            passwordHash,
            role: input.role,
            isActive: true,
            mustChangePassword: true,
          },
          client,
        );

        await repository.setUserVenues(created.id, venueIds, client);
        await repository.insertAuditLog(
          {
            actorId,
            action: USER_AUDIT_ACTIONS.CREATED,
            entityType: 'user',
            entityId: created.id,
            details: {
              changedFields: ['name', 'email', 'role', 'venueIds'],
              roleBefore: null,
              roleAfter: input.role,
              venueIdsAdded: venueIds,
              venueIdsRemoved: [],
            },
            ip,
          },
          client,
        );

        const withVenues = await repository.findUserWithVenues(created.id, client);
        if (!withVenues) {
          throw new Error('Failed to load created user');
        }
        return withVenues;
      });

      return { user: toPublicUser(user), temporaryPassword };
    } catch (error) {
      if (error instanceof EmailConflictError) {
        throw emailConflict();
      }
      throw error;
    }
  }

  async function listUsers({ query }) {
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const rows = await repository.listUsers({
      filters: {
        role: query.role,
        venueId: query.venueId,
        isActive: query.isActive,
        search: query.search,
      },
      cursor,
      limit: query.limit,
    });

    const hasMore = rows.length > query.limit;
    const data = rows.slice(0, query.limit);
    const nextCursor = hasMore ? encodeCursor(data[data.length - 1]) : null;

    return {
      data: data.map(toPublicUser),
      nextCursor,
    };
  }

  async function getUser({ userId }) {
    const user = await repository.findUserWithVenues(userId);
    if (!user) {
      throw userNotFound();
    }
    return toPublicUser(user);
  }

  async function updateUser({ actorId, userId, input, ip }) {
    const hasName = Object.hasOwn(input, 'name');
    const hasRole = Object.hasOwn(input, 'role');
    const hasVenueIds = Object.hasOwn(input, 'venueIds');
    const hasIsActive = Object.hasOwn(input, 'isActive');

    if (!hasName && !hasRole && !hasVenueIds && !hasIsActive) {
      throw new AppError(400, 'VALIDATION_ERROR', 'At least one field is required.');
    }

    if (
      actorId === userId &&
      ((hasRole && input.role !== 'admin') || input.isActive === false)
    ) {
      throw cannotModifySelf();
    }

    const user = await withTransaction(async (client) => {
      if (hasRole || hasIsActive) {
        await repository.acquireRoleMutationLock(client);
      }

      const target = await repository.findUserForUpdate(userId, client);
      if (!target) {
        throw userNotFound();
      }

      const currentVenueIds = await repository.findVenueIdsForUser(userId, client);
      let finalVenueIds = currentVenueIds;
      let activeVenueIds = await repository.findActiveVenueIds(currentVenueIds, client);

      if (Object.hasOwn(input, 'venueIds')) {
        finalVenueIds = uniqueVenueIds(input.venueIds);
        activeVenueIds = await repository.findActiveVenueIds(finalVenueIds, client);
        if (activeVenueIds.length !== finalVenueIds.length) {
          throw invalidVenues();
        }
      }

      const finalRole = hasRole ? input.role : target.role;
      const finalIsActive = hasIsActive ? input.isActive : target.isActive;

      if (finalRole !== 'admin' && activeVenueIds.length === 0) {
        throw venueRequired();
      }

      if (hasRole || hasIsActive) {
        const removesActiveAdmin =
          target.role === 'admin' &&
          target.isActive &&
          (finalRole !== 'admin' || !finalIsActive);

        if (removesActiveAdmin) {
          const otherActiveAdmins = await repository.countOtherActiveAdmins(userId, client);
          if (otherActiveAdmins === 0) {
            throw lastAdmin();
          }
        }
      }

      const changes = {};
      const changedFields = [];

      if (Object.hasOwn(input, 'name') && input.name !== target.name) {
        changes.name = input.name;
        changedFields.push('name');
      }

      if (hasRole && input.role !== target.role) {
        changes.role = input.role;
        changedFields.push('role');
      }

      if (hasIsActive && input.isActive !== target.isActive) {
        changes.isActive = input.isActive;
        changedFields.push('isActive');
      }

      const addedVenueIds = finalVenueIds.filter(
        (venueId) => !currentVenueIds.includes(venueId),
      );
      const removedVenueIds = currentVenueIds.filter(
        (venueId) => !finalVenueIds.includes(venueId),
      );
      const venuesChanged =
        Object.hasOwn(input, 'venueIds') &&
        (addedVenueIds.length > 0 || removedVenueIds.length > 0);

      if (venuesChanged) {
        changedFields.push('venueIds');
      }

      if (changedFields.length === 0) {
        const current = await repository.findUserWithVenues(userId, client);
        if (!current) {
          throw userNotFound();
        }
        return current;
      }

      if (Object.keys(changes).length > 0) {
        await repository.updateUser(userId, changes, client);
      }

      if (venuesChanged) {
        await repository.setUserVenues(userId, finalVenueIds, client);
      }

      const roleChanged = target.role !== finalRole;
      const roleChangedToReporter = roleChanged && finalRole === 'reporter';
      if (removedVenueIds.length > 0 || roleChanged) {
        await onTeamMembershipCleanup({
          db: client,
          userId,
          removedVenueIds,
          roleChangedToReporter,
        });
      }

      if (target.isActive && !finalIsActive) {
        await repository.bumpTokenVersion(userId, client);
        await repository.revokeAllUserRefreshTokens(userId, now(), client);
      }

      await repository.insertAuditLog(
        {
          actorId,
          action: USER_AUDIT_ACTIONS.UPDATED,
          entityType: 'user',
          entityId: userId,
          details: {
            changedFields,
            roleBefore: target.role,
            roleAfter: finalRole,
            venueIdsAdded: addedVenueIds,
            venueIdsRemoved: removedVenueIds,
          },
          ip,
        },
        client,
      );

      const updated = await repository.findUserWithVenues(userId, client);
      if (!updated) {
        throw userNotFound();
      }
      return updated;
    });

    return toPublicUser(user);
  }

  async function resetPassword({ actorId, userId, ip }) {
    const target = await repository.findUserById(userId);
    if (!target) {
      throw userNotFound();
    }

    const temporaryPassword = password.generateTemporaryPassword(target.email);
    const passwordHash = await password.hashPassword(temporaryPassword);

    await withTransaction(async (client) => {
      const locked = await repository.findUserForUpdate(userId, client);
      if (!locked) {
        throw userNotFound();
      }

      const updated = await repository.updatePassword(userId, passwordHash, client);
      if (!updated) {
        throw userNotFound();
      }

      await repository.bumpTokenVersion(userId, client);
      await repository.revokeAllUserRefreshTokens(userId, now(), client);
      await repository.insertAuditLog(
        {
          actorId,
          action: USER_AUDIT_ACTIONS.PASSWORD_RESET,
          entityType: 'user',
          entityId: userId,
          details: {
            changedFields: ['mustChangePassword'],
            mustChangePassword: true,
          },
          ip,
        },
        client,
      );
    });

    return { temporaryPassword };
  }

  return {
    createUser,
    listUsers,
    getUser,
    updateUser,
    resetPassword,
  };
}
