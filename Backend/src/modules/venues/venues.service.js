import { AppError } from '../../lib/errors.js';
import { VenueNameConflictError } from './venues.repository.js';

export const VENUE_AUDIT_ACTIONS = Object.freeze({
  CREATED: 'venue.created',
  UPDATED: 'venue.updated',
});

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function nullIfBlank(value) {
  if (value === undefined || value === null) {
    return null;
  }

  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

function venueNotFound() {
  return new AppError(404, 'NOT_FOUND', 'Venue not found.');
}

function nameTaken() {
  return new AppError(409, 'NAME_TAKEN', 'Venue name already exists.');
}

function invalidCursor() {
  return new AppError(400, 'INVALID_CURSOR', 'Invalid cursor.');
}

function invalidActiveFilter() {
  return new AppError(400, 'VALIDATION_ERROR', 'Invalid query parameters.', [
    {
      field: 'active',
      message: 'Non-admin users cannot list inactive venues.',
    },
  ]);
}

function encodeCursor(venue) {
  return Buffer.from(
    JSON.stringify({
      createdAt: new Date(venue.createdAt).toISOString(),
      id: venue.id,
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

function toPublicVenue(venue) {
  return {
    id: venue.id,
    name: venue.name,
    address: venue.address,
    timezone: venue.timezone,
    isActive: venue.isActive,
    createdAt: venue.createdAt,
    updatedAt: venue.updatedAt,
  };
}

export function createVenuesService({ repository }) {
  async function createVenue({ actorId, input, ip }) {
    const name = String(input.name).trim();
    const address = nullIfBlank(input.address);
    const timezone = String(input.timezone).trim();

    const existingId = await repository.findVenueByName(name);
    if (existingId) {
      throw nameTaken();
    }

    try {
      const venue = await repository.withTransaction(async (client) => {
        const created = await repository.createVenue(
          {
            name,
            address,
            timezone,
            isActive: input.isActive,
          },
          client,
        );

        await repository.insertAuditLog(
          {
            actorId,
            action: VENUE_AUDIT_ACTIONS.CREATED,
            entityType: 'venue',
            entityId: created.id,
            details: {
              changedFields: ['name', 'address', 'timezone', 'isActive'],
              before: null,
              after: {
                name: created.name,
                address: created.address,
                timezone: created.timezone,
                isActive: created.isActive,
              },
            },
            ip,
          },
          client,
        );

        return created;
      });

      return toPublicVenue(venue);
    } catch (error) {
      if (error instanceof VenueNameConflictError) {
        throw nameTaken();
      }
      throw error;
    }
  }

  async function listVenues({ scope, query }) {
    if (!scope.isGlobal && query.active === false) {
      throw invalidActiveFilter();
    }

    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const rows = await repository.listVenues({
      scope,
      filters: {
        active: scope.isGlobal ? query.active : true,
        search: query.search,
      },
      cursor,
      limit: query.limit,
    });

    const hasMore = rows.length > query.limit;
    const data = rows.slice(0, query.limit);
    const nextCursor = hasMore ? encodeCursor(data[data.length - 1]) : null;

    return {
      data: data.map(toPublicVenue),
      nextCursor,
    };
  }

  async function getVenue({ scope, venueId }) {
    const venue = await repository.findVenueById({ scope, venueId });
    if (!venue) {
      throw venueNotFound();
    }
    return toPublicVenue(venue);
  }

  async function updateVenue({ actorId, scope, venueId, input, ip }) {
    try {
      const venue = await repository.withTransaction(async (client) => {
        const target = await repository.findVenueForUpdate({ scope, venueId }, client);
        if (!target) {
          throw venueNotFound();
        }

        const changes = {};
        const changedFields = [];

        if (Object.hasOwn(input, 'name')) {
          const name = String(input.name).trim();
          if (name !== target.name) {
            const existingId = await repository.findVenueByName(name, {
              excludeId: venueId,
              db: client,
            });
            if (existingId) {
              throw nameTaken();
            }
            changes.name = name;
            changedFields.push('name');
          }
        }

        if (Object.hasOwn(input, 'address')) {
          const address = nullIfBlank(input.address);
          if (address !== target.address) {
            changes.address = address;
            changedFields.push('address');
          }
        }

        if (Object.hasOwn(input, 'timezone')) {
          const timezone = String(input.timezone).trim();
          if (timezone !== target.timezone) {
            changes.timezone = timezone;
            changedFields.push('timezone');
          }
        }

        if (Object.hasOwn(input, 'isActive') && input.isActive !== target.isActive) {
          changes.isActive = input.isActive;
          changedFields.push('isActive');
        }

        if (changedFields.length === 0) {
          return target;
        }

        const updated = await repository.updateVenue(venueId, changes, client);
        if (!updated) {
          throw venueNotFound();
        }

        await repository.insertAuditLog(
          {
            actorId,
            action: VENUE_AUDIT_ACTIONS.UPDATED,
            entityType: 'venue',
            entityId: venueId,
            details: {
              changedFields,
              before: {
                name: target.name,
                address: target.address,
                timezone: target.timezone,
                isActive: target.isActive,
              },
              after: {
                name: updated.name,
                address: updated.address,
                timezone: updated.timezone,
                isActive: updated.isActive,
              },
            },
            ip,
          },
          client,
        );

        return updated;
      });

      return toPublicVenue(venue);
    } catch (error) {
      if (error instanceof VenueNameConflictError) {
        throw nameTaken();
      }
      throw error;
    }
  }

  return {
    createVenue,
    listVenues,
    getVenue,
    updateVenue,
  };
}
