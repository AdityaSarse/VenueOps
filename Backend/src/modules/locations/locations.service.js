import { AppError } from '../../lib/errors.js';
import { LocationNameConflictError } from './locations.repository.js';

export const LOCATION_LIST_CAP = 2000;

export const LOCATION_AUDIT_ACTIONS = Object.freeze({
  CREATED: 'location.created',
  UPDATED: 'location.updated',
  MOVED: 'location.moved',
  DEACTIVATED: 'location.deactivated',
  REACTIVATED: 'location.reactivated',
});

const MAX_DEPTH = 4;
const CHANGED_FIELD_ORDER = Object.freeze(['name', 'kind', 'parentId', 'isActive']);

function locationNotFound() {
  return new AppError(404, 'NOT_FOUND', 'Location not found.');
}

function venueNotFound() {
  return new AppError(404, 'NOT_FOUND', 'Venue not found.');
}

function nameTaken() {
  return new AppError(409, 'NAME_TAKEN', 'Location name already exists among siblings.');
}

function venueInactive() {
  return new AppError(409, 'VENUE_INACTIVE', 'The venue is inactive.');
}

function parentInactive() {
  return new AppError(409, 'PARENT_INACTIVE', 'The parent location is inactive.');
}

function maxDepthExceeded() {
  return new AppError(409, 'MAX_DEPTH_EXCEEDED', 'Location tree depth cannot exceed 4.');
}

function cycleNotAllowed() {
  return new AppError(409, 'CYCLE_NOT_ALLOWED', 'A location cannot move under itself or its descendants.');
}

function invalidActiveFilter() {
  return new AppError(400, 'VALIDATION_ERROR', 'Invalid query parameters.', [
    {
      field: 'active',
      message: 'Non-admin users cannot list inactive locations.',
    },
  ]);
}

function toPublicLocation(location) {
  return {
    id: location.id,
    venueId: location.venueId,
    parentId: location.parentId,
    name: location.name,
    kind: location.kind,
    isActive: location.isActive,
    createdAt: location.createdAt,
    updatedAt: location.updatedAt,
  };
}

function locationSnapshot(location) {
  return {
    name: location.name,
    kind: location.kind,
    parentId: location.parentId,
    isActive: location.isActive,
  };
}

function changedFields(changes) {
  return CHANGED_FIELD_ORDER.filter((field) => Object.hasOwn(changes, field));
}

export function createLocationsService({ repository }) {
  async function createLocation({ actorId, scope, venueId, input, ip }) {
    const name = String(input.name).trim();
    const parentId = input.parentId ?? null;

    try {
      const created = await repository.withTransaction(async (client) => {
        await repository.lockVenueTree({ scope, venueId }, client);

        const venue = await repository.findVenueForLocationWrite({ scope, venueId }, client);
        if (!venue) {
          throw venueNotFound();
        }
        if (!venue.isActive) {
          throw venueInactive();
        }

        if (parentId !== null) {
          const parent = await repository.findParentForWrite(
            { scope, venueId, parentId },
            client,
          );
          if (!parent) {
            throw locationNotFound();
          }
          if (!parent.isActive) {
            throw parentInactive();
          }

          const parentDepth = await repository.getParentDepth(
            { scope, venueId, locationId: parentId },
            client,
          );
          if (parentDepth === null) {
            throw locationNotFound();
          }
          if (parentDepth + 1 > MAX_DEPTH) {
            throw maxDepthExceeded();
          }
        }

        const location = await repository.createLocation(
          {
            scope,
            venueId,
            parentId,
            name,
            kind: input.kind,
            isActive: input.isActive ?? true,
          },
          client,
        );

        await repository.insertAuditLog(
          {
            actorId,
            action: LOCATION_AUDIT_ACTIONS.CREATED,
            entityType: 'location',
            entityId: location.id,
            details: {
              changedFields: [...CHANGED_FIELD_ORDER],
              before: null,
              after: locationSnapshot(location),
            },
            ip,
          },
          client,
        );

        return location;
      });

      return toPublicLocation(created);
    } catch (error) {
      if (error instanceof LocationNameConflictError) {
        throw nameTaken();
      }
      throw error;
    }
  }

  async function listLocations({ scope, venueId, query }) {
    if (!scope.isGlobal && query.active === false) {
      throw invalidActiveFilter();
    }

    const venue = await repository.findVenueForLocationRead({ scope, venueId });
    if (!venue) {
      throw venueNotFound();
    }

    const active = scope.isGlobal ? (query.active ?? true) : true;
    const rows = await repository.listLocations({
      scope,
      venueId,
      filters: {
        active,
        kind: query.kind,
      },
      limit: LOCATION_LIST_CAP,
    });

    const hasMore = rows.length > LOCATION_LIST_CAP;
    const data = rows.slice(0, LOCATION_LIST_CAP);

    return {
      data: data.map(toPublicLocation),
      hasMore,
    };
  }

  async function getLocation({ scope, venueId, locationId }) {
    const location = await repository.findLocationById({
      scope,
      venueId,
      locationId,
      includeInactive: scope.isGlobal,
    });
    if (!location) {
      throw locationNotFound();
    }
    return toPublicLocation(location);
  }

  async function updateLocation({
    actorId,
    scope,
    venueId,
    locationId,
    input,
    ip,
  }) {
    try {
      const updated = await repository.withTransaction(async (client) => {
        await repository.lockVenueTree({ scope, venueId }, client);

        const target = await repository.findLocationForUpdate(
          { scope, venueId, locationId },
          client,
        );
        if (!target) {
          throw locationNotFound();
        }

        const changes = {};

        if (Object.hasOwn(input, 'name')) {
          const name = String(input.name).trim();
          if (name !== target.name) {
            changes.name = name;
          }
        }

        if (Object.hasOwn(input, 'kind') && input.kind !== target.kind) {
          changes.kind = input.kind;
        }

        const requestedParentId = Object.hasOwn(input, 'parentId')
          ? (input.parentId ?? null)
          : target.parentId;
        const parentChanged =
          Object.hasOwn(input, 'parentId') &&
          requestedParentId !== target.parentId;

        if (parentChanged) {
          changes.parentId = requestedParentId;
        }

        if (Object.hasOwn(input, 'isActive') && input.isActive !== target.isActive) {
          changes.isActive = input.isActive;
        }

        const fields = changedFields(changes);
        if (fields.length === 0) {
          return target;
        }

        if (parentChanged) {
          if (requestedParentId !== null) {
            const parent = await repository.findParentForWrite(
              { scope, venueId, parentId: requestedParentId },
              client,
            );
            if (!parent) {
              throw locationNotFound();
            }
            if (!parent.isActive) {
              throw parentInactive();
            }

            const cycle = await repository.isInSubtree(
              {
                scope,
                venueId,
                locationId,
                candidateId: requestedParentId,
              },
              client,
            );
            if (cycle) {
              throw cycleNotAllowed();
            }
          }

          const parentDepth =
            requestedParentId === null
              ? 0
              : await repository.getParentDepth(
                  { scope, venueId, locationId: requestedParentId },
                  client,
                );
          if (parentDepth === null) {
            throw locationNotFound();
          }

          const subtreeHeight = await repository.getSubtreeHeight(
            { scope, venueId, locationId },
            client,
          );
          if (subtreeHeight === null) {
            throw locationNotFound();
          }
          if (parentDepth + 1 + subtreeHeight > MAX_DEPTH) {
            throw maxDepthExceeded();
          }
        }

        const deactivating = changes.isActive === false && target.isActive === true;
        const reactivating = changes.isActive === true && target.isActive === false;

        if (reactivating && !parentChanged && target.parentId !== null) {
          const parent = await repository.findParentForWrite(
            { scope, venueId, parentId: target.parentId },
            client,
          );
          if (!parent) {
            throw locationNotFound();
          }
          if (!parent.isActive) {
            throw parentInactive();
          }
        }

        const location = await repository.updateLocation(
          { scope, venueId, locationId, changes },
          client,
        );
        if (!location) {
          throw locationNotFound();
        }

        const details = {
          changedFields: fields,
          before: locationSnapshot(target),
          after: locationSnapshot(location),
        };

        if (deactivating) {
          const descendantsChanged = await repository.deactivateSubtree(
            { scope, venueId, locationId },
            client,
          );
          details.cascadeCount = descendantsChanged + 1;
        }

        const action = parentChanged
          ? LOCATION_AUDIT_ACTIONS.MOVED
          : deactivating
            ? LOCATION_AUDIT_ACTIONS.DEACTIVATED
            : reactivating
              ? LOCATION_AUDIT_ACTIONS.REACTIVATED
              : LOCATION_AUDIT_ACTIONS.UPDATED;

        await repository.insertAuditLog(
          {
            actorId,
            action,
            entityType: 'location',
            entityId: locationId,
            details,
            ip,
          },
          client,
        );

        return location;
      });

      return toPublicLocation(updated);
    } catch (error) {
      if (error instanceof LocationNameConflictError) {
        throw nameTaken();
      }
      throw error;
    }
  }

  return {
    createLocation,
    listLocations,
    getLocation,
    updateLocation,
  };
}
