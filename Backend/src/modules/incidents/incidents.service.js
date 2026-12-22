import { AppError } from '../../lib/errors.js';
import { canTransition, getTransition } from './incidents.transitions.js';

export const INCIDENT_AUDIT_ACTIONS = Object.freeze({
  CREATED: 'incident.created',
  UPDATED: 'incident.updated',
  ASSIGNED: 'incident.assigned',
  STATUS_CHANGED: 'incident.status_changed',
  COMMENTED: 'incident.commented',
});

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MIN_IDEMPOTENCY_KEY_LENGTH = 8;
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const EDIT_FIELDS = Object.freeze(['title', 'description']);
const STATUS_FIELDS = Object.freeze([
  'status',
  'statusReason',
  'resolutionNote',
  'resolvedAt',
  'closedAt',
  'cancelledAt',
]);
const ASSIGNMENT_FIELDS = Object.freeze([
  'status',
  'assignedTeamId',
  'assignedUserId',
]);

function incidentNotFound() {
  return new AppError(404, 'NOT_FOUND', 'Incident not found.');
}

function venueNotFound() {
  return new AppError(404, 'NOT_FOUND', 'Venue not found.');
}

function locationNotFound() {
  return new AppError(404, 'NOT_FOUND', 'Location not found.');
}

function teamNotFound() {
  return new AppError(404, 'NOT_FOUND', 'Team not found.');
}

function idempotencyKeyRequired() {
  return new AppError(
    400,
    'IDEMPOTENCY_KEY_REQUIRED',
    'The Idempotency-Key header is required.',
  );
}

function validationError(message, field) {
  return new AppError(400, 'VALIDATION_ERROR', message, [
    {
      field,
      message,
    },
  ]);
}

function idempotencyConflict() {
  return new AppError(
    409,
    'IDEMPOTENCY_CONFLICT',
    'The idempotency key was already used with a different request body.',
  );
}

function venueInactive() {
  return new AppError(409, 'VENUE_INACTIVE', 'The venue is inactive.');
}

function locationInactive() {
  return new AppError(409, 'LOCATION_INACTIVE', 'The location is inactive.');
}

function invalidTransition() {
  return new AppError(409, 'INVALID_TRANSITION', 'Invalid status transition.');
}

function teamNotActive() {
  return new AppError(409, 'TEAM_NOT_ACTIVE', 'The team is inactive.');
}

function memberNotEligible() {
  return new AppError(
    409,
    'MEMBER_NOT_ELIGIBLE',
    'User is not an eligible member of this team.',
  );
}

function forbidden(message) {
  return new AppError(403, 'FORBIDDEN', message);
}

function invalidCursor() {
  return new AppError(400, 'INVALID_CURSOR', 'Invalid cursor.');
}

function toPublicIncident(incident) {
  return {
    id: incident.id,
    venueId: incident.venueId,
    locationId: incident.locationId,
    type: incident.type,
    severity: incident.severity,
    status: incident.status,
    title: incident.title,
    description: incident.description,
    reporterId: incident.reporterId,
    assignedTeamId: incident.assignedTeamId,
    assignedUserId: incident.assignedUserId,
    resolutionNote: incident.resolutionNote,
    statusReason: incident.statusReason,
    createdAt: incident.createdAt,
    updatedAt: incident.updatedAt,
    resolvedAt: incident.resolvedAt,
    closedAt: incident.closedAt,
    cancelledAt: incident.cancelledAt,
  };
}

function normalizeCreateBody(input) {
  return {
    locationId: input.locationId,
    type: input.type,
    severity: input.severity,
    title: String(input.title).trim(),
    description: String(input.description).trim(),
  };
}

function sameCreateBody(incident, body) {
  return (
    incident.locationId === body.locationId &&
    incident.type === body.type &&
    incident.severity === body.severity &&
    incident.title === body.title &&
    incident.description === body.description
  );
}

function normalizeIdempotencyKey(idempotencyKey) {
  if (
    typeof idempotencyKey !== 'string' ||
    idempotencyKey.trim().length === 0
  ) {
    throw idempotencyKeyRequired();
  }

  const key = idempotencyKey.trim();
  if (
    key.length < MIN_IDEMPOTENCY_KEY_LENGTH ||
    key.length > MAX_IDEMPOTENCY_KEY_LENGTH
  ) {
    throw validationError(
      'The Idempotency-Key header must be between 8 and 128 characters.',
      'Idempotency-Key',
    );
  }

  return key;
}

function pickFields(source, fields) {
  return Object.fromEntries(fields.map((field) => [field, source[field]]));
}

function editSnapshot(incident) {
  return pickFields(incident, EDIT_FIELDS);
}

function statusSnapshot(incident) {
  return pickFields(incident, STATUS_FIELDS);
}

function assignmentSnapshot(incident) {
  return pickFields(incident, ASSIGNMENT_FIELDS);
}

function encodeCursor(incident) {
  return Buffer.from(
    JSON.stringify({
      createdAt: new Date(incident.createdAt).toISOString(),
      id: incident.id,
    }),
    'utf8',
  ).toString('base64url');
}

function decodeCursor(cursor) {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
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

function compareIds(left, right) {
  try {
    const a = BigInt(left);
    const b = BigInt(right);
    if (a < b) {
      return -1;
    }
    if (a > b) {
      return 1;
    }
    return 0;
  } catch (_error) {
    return String(left).localeCompare(String(right));
  }
}

function compareTimelineEntries(left, right) {
  const leftTime = new Date(left.createdAt).getTime();
  const rightTime = new Date(right.createdAt).getTime();

  if (leftTime !== rightTime) {
    return leftTime - rightTime;
  }

  if (left.source !== right.source) {
    return left.source === 'audit' ? -1 : 1;
  }

  return compareIds(left.id, right.id);
}

function mergeTimeline(auditRows, commentRows) {
  const auditEntries = auditRows
    .filter((entry) => entry.action !== INCIDENT_AUDIT_ACTIONS.COMMENTED)
    .map((entry) => ({
      source: 'audit',
      id: entry.id,
      actorId: entry.actorId,
      action: entry.action,
      details: entry.details,
      createdAt: entry.createdAt,
    }));

  const commentEntries = commentRows.map((entry) => ({
    source: 'comment',
    id: entry.id,
    actorId: entry.authorId,
    body: entry.body,
    createdAt: entry.createdAt,
  }));

  return [...auditEntries, ...commentEntries].sort(compareTimelineEntries);
}

function assertCanEdit(incident, actorId, actorRole) {
  if (actorRole === 'reporter') {
    if (incident.reporterId !== actorId || incident.status !== 'reported') {
      throw forbidden(
        'Reporters can edit only their own incidents while they are reported.',
      );
    }
    return;
  }

  if (actorRole === 'admin' || actorRole === 'manager') {
    if (incident.status === 'closed' || incident.status === 'cancelled') {
      throw forbidden('Closed and cancelled incidents cannot be edited.');
    }
    return;
  }

  throw forbidden('You cannot edit this incident.');
}

export function createIncidentsService({ repository }) {
  async function createIncident({
    actorId,
    scope,
    venueId,
    idempotencyKey,
    input,
    ip,
  }) {
    const key = normalizeIdempotencyKey(idempotencyKey);
    const body = normalizeCreateBody(input);

    return repository.withTransaction(async (client) => {
      const existing = await repository.findIncidentByIdempotencyKey(
        {
          scope,
          venueId,
          reporterId: actorId,
          idempotencyKey: key,
        },
        client,
      );

      if (existing) {
        if (!sameCreateBody(existing, body)) {
          throw idempotencyConflict();
        }

        return {
          incident: toPublicIncident(existing),
          replayed: true,
        };
      }

      const venue = await repository.findVenueForIncidentWrite(
        { scope, venueId },
        client,
      );
      if (!venue) {
        throw venueNotFound();
      }
      if (!venue.isActive) {
        throw venueInactive();
      }

      const location = await repository.findLocationForIncidentCreate(
        { scope, venueId, locationId: body.locationId },
        client,
      );
      if (!location) {
        throw locationNotFound();
      }
      if (!location.isActive) {
        throw locationInactive();
      }

      const created = await repository.createIncidentIdempotent(
        {
          scope,
          venueId,
          locationId: body.locationId,
          type: body.type,
          severity: body.severity,
          title: body.title,
          description: body.description,
          reporterId: actorId,
          idempotencyKey: key,
        },
        client,
      );

      if (!created.inserted) {
        if (!created.incident) {
          throw idempotencyConflict();
        }
        if (!sameCreateBody(created.incident, body)) {
          throw idempotencyConflict();
        }

        return {
          incident: toPublicIncident(created.incident),
          replayed: true,
        };
      }

      await repository.insertAuditLog(
        {
          actorId,
          action: INCIDENT_AUDIT_ACTIONS.CREATED,
          entityType: 'incident',
          entityId: created.incident.id,
          details: {
            changedFields: ['locationId', 'type', 'severity', 'status'],
            before: null,
            after: {
              locationId: created.incident.locationId,
              type: created.incident.type,
              severity: created.incident.severity,
              status: created.incident.status,
              assignedTeamId: created.incident.assignedTeamId,
              assignedUserId: created.incident.assignedUserId,
            },
          },
          ip,
        },
        client,
      );

      return {
        incident: toPublicIncident(created.incident),
        replayed: false,
      };
    });
  }

  async function listIncidents({ scope, venueId, viewer, query }) {
    const venue = await repository.findVenueForIncidentRead(
      { scope, venueId },
    );
    if (!venue) {
      throw venueNotFound();
    }

    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const rows = await repository.listIncidents({
      scope,
      venueId,
      viewer,
      filters: {
        status: query.status,
        type: query.type,
        severity: query.severity,
        locationId: query.locationId,
        teamId: query.teamId,
        reporterId: query.reporterId,
        from: query.from,
        to: query.to,
        q: query.q,
      },
      cursor,
      limit: query.limit,
    });

    const hasMore = rows.length > query.limit;
    const data = rows.slice(0, query.limit);
    const nextCursor = hasMore ? encodeCursor(data[data.length - 1]) : null;

    return {
      data: data.map(toPublicIncident),
      nextCursor,
    };
  }

  async function getIncident({ scope, venueId, incidentId, viewer }) {
    const incident = await repository.findIncidentById({
      scope,
      venueId,
      incidentId,
      viewer,
    });
    if (!incident) {
      throw incidentNotFound();
    }

    const [comments, timeline] = await Promise.all([
      repository.listComments({ scope, venueId, incidentId }),
      repository.listTimeline({ scope, venueId, incidentId }),
    ]);

    return {
      ...toPublicIncident(incident),
      comments,
      timeline: mergeTimeline(timeline, comments),
    };
  }

  async function getTimeline({ scope, venueId, incidentId, viewer }) {
    const incident = await repository.findIncidentById({
      scope,
      venueId,
      incidentId,
      viewer,
    });
    if (!incident) {
      throw incidentNotFound();
    }

    const [comments, timeline] = await Promise.all([
      repository.listComments({ scope, venueId, incidentId }),
      repository.listTimeline({ scope, venueId, incidentId }),
    ]);

    return mergeTimeline(timeline, comments);
  }

  async function updateIncident({
    actorId,
    actorRole,
    scope,
    venueId,
    incidentId,
    input,
    ip,
  }) {
    return repository.withTransaction(async (client) => {
      const target = await repository.lockIncidentForWrite(
        { scope, venueId, incidentId },
        client,
      );
      if (!target) {
        throw incidentNotFound();
      }

      const visible = await repository.findIncidentById(
        {
          scope,
          venueId,
          incidentId,
          viewer: { id: actorId, role: actorRole },
        },
        client,
      );
      if (!visible) {
        throw incidentNotFound();
      }

      assertCanEdit(target, actorId, actorRole);

      const changes = {};

      if (Object.hasOwn(input, 'title')) {
        const title = String(input.title).trim();
        if (title !== target.title) {
          changes.title = title;
        }
      }

      if (Object.hasOwn(input, 'description')) {
        const description = String(input.description).trim();
        if (description !== target.description) {
          changes.description = description;
        }
      }

      const changedFields = EDIT_FIELDS.filter((field) =>
        Object.hasOwn(changes, field),
      );
      if (changedFields.length === 0) {
        return toPublicIncident(target);
      }

      const updated = await repository.updateIncident(
        { scope, venueId, incidentId, changes },
        client,
      );
      if (!updated) {
        throw incidentNotFound();
      }

      await repository.insertAuditLog(
        {
          actorId,
          action: INCIDENT_AUDIT_ACTIONS.UPDATED,
          entityType: 'incident',
          entityId: incidentId,
          details: {
            changedFields,
            before: editSnapshot(target),
            after: editSnapshot(updated),
          },
          ip,
        },
        client,
      );

      return toPublicIncident(updated);
    });
  }

  async function assignIncident({
    actorId,
    actorRole,
    scope,
    venueId,
    incidentId,
    input,
    ip,
  }) {
    return repository.withTransaction(async (client) => {
      const target = await repository.lockIncidentForWrite(
        { scope, venueId, incidentId },
        client,
      );
      if (!target) {
        throw incidentNotFound();
      }

      const visible = await repository.findIncidentById(
        {
          scope,
          venueId,
          incidentId,
          viewer: { id: actorId, role: actorRole },
        },
        client,
      );
      if (!visible) {
        throw incidentNotFound();
      }

      if (actorRole !== 'admin' && actorRole !== 'manager') {
        throw forbidden('Only managers and admins can assign incidents.');
      }

      if (target.status !== 'reported') {
        throw invalidTransition();
      }

      const team = await repository.findTeamForAssignment(
        { scope, venueId, teamId: input.teamId },
        client,
      );
      if (!team) {
        throw teamNotFound();
      }
      if (!team.isActive) {
        throw teamNotActive();
      }

      let assignedUserId = null;
      if (input.userId) {
        const member = await repository.findTeamMemberForAssignment(
          {
            scope,
            venueId,
            teamId: input.teamId,
            userId: input.userId,
          },
          client,
        );
        if (!member) {
          throw memberNotEligible();
        }
        assignedUserId = input.userId;
      }

      const updated = await repository.updateIncidentStatus(
        {
          scope,
          venueId,
          incidentId,
          changes: {
            status: 'assigned',
            assignedTeamId: input.teamId,
            assignedUserId,
          },
        },
        client,
      );
      if (!updated) {
        throw incidentNotFound();
      }

      await repository.insertAuditLog(
        {
          actorId,
          action: INCIDENT_AUDIT_ACTIONS.ASSIGNED,
          entityType: 'incident',
          entityId: incidentId,
          details: {
            changedFields: [...ASSIGNMENT_FIELDS],
            before: assignmentSnapshot(target),
            after: assignmentSnapshot(updated),
          },
          ip,
        },
        client,
      );

      return toPublicIncident(updated);
    });
  }

  async function transitionIncident({
    actorId,
    actorRole,
    scope,
    venueId,
    incidentId,
    input,
    ip,
  }) {
    return repository.withTransaction(async (client) => {
      const target = await repository.lockIncidentForWrite(
        { scope, venueId, incidentId },
        client,
      );
      if (!target) {
        throw incidentNotFound();
      }

      const visible = await repository.findIncidentById(
        {
          scope,
          venueId,
          incidentId,
          viewer: { id: actorId, role: actorRole },
        },
        client,
      );
      if (!visible) {
        throw incidentNotFound();
      }

      let isAssignedTeamMember = false;
      if (actorRole === 'responder') {
        const member = await repository.findTeamMemberForAssignment(
          {
            scope,
            venueId,
            teamId: target.assignedTeamId,
            userId: actorId,
          },
          client,
        );
        if (!member) {
          throw incidentNotFound();
        }
        isAssignedTeamMember = true;
      }

      if (
        !canTransition({
          from: target.status,
          to: input.to,
          role: actorRole,
          isAssignedTeamMember,
        })
      ) {
        throw invalidTransition();
      }

      const rule = getTransition(target.status, input.to);
      if (!rule) {
        throw invalidTransition();
      }

      const reason =
        typeof input.reason === 'string' ? input.reason.trim() : '';
      const resolutionNote =
        typeof input.resolutionNote === 'string'
          ? input.resolutionNote.trim()
          : '';

      if (rule.requiresReason && reason.length === 0) {
        throw validationError('A reason is required.', 'reason');
      }

      if (rule.requiresResolutionNote && resolutionNote.length === 0) {
        throw validationError(
          'A resolution note is required.',
          'resolutionNote',
        );
      }

      if (rule.requiresTeam) {
        throw invalidTransition();
      }

      const now = new Date();
      const changes = { status: input.to };

      if (input.to === 'cancelled') {
        changes.statusReason = reason;
        changes.cancelledAt = now;
      }

      if (input.to === 'resolved') {
        changes.resolutionNote = resolutionNote;
        changes.resolvedAt = now;
      }

      if (target.status === 'resolved' && input.to === 'in_progress') {
        changes.statusReason = reason;
        changes.resolvedAt = null;
      }

      if (input.to === 'closed') {
        changes.closedAt = now;
      }

      const updated = await repository.updateIncidentStatus(
        { scope, venueId, incidentId, changes },
        client,
      );
      if (!updated) {
        throw incidentNotFound();
      }

      const before = statusSnapshot(target);
      const after = statusSnapshot(updated);
      const changedFields = STATUS_FIELDS.filter(
        (field) => before[field] !== after[field],
      );

      await repository.insertAuditLog(
        {
          actorId,
          action: INCIDENT_AUDIT_ACTIONS.STATUS_CHANGED,
          entityType: 'incident',
          entityId: incidentId,
          details: {
            changedFields,
            fromStatus: target.status,
            toStatus: updated.status,
            before,
            after,
            ...(input.to === 'cancelled' ||
            (target.status === 'resolved' && input.to === 'in_progress')
              ? { reason }
              : {}),
            ...(input.to === 'resolved' ? { resolutionNote } : {}),
          },
          ip,
        },
        client,
      );

      return toPublicIncident(updated);
    });
  }

  async function addComment({
    actorId,
    actorRole,
    scope,
    venueId,
    incidentId,
    input,
    ip,
  }) {
    return repository.withTransaction(async (client) => {
      const target = await repository.lockIncidentForWrite(
        { scope, venueId, incidentId },
        client,
      );
      if (!target) {
        throw incidentNotFound();
      }

      const visible = await repository.findIncidentById(
        {
          scope,
          venueId,
          incidentId,
          viewer: { id: actorId, role: actorRole },
        },
        client,
      );
      if (!visible) {
        throw incidentNotFound();
      }

      if (
        target.status === 'closed' &&
        actorRole !== 'admin' &&
        actorRole !== 'manager'
      ) {
        throw forbidden(
          'Only managers and admins can comment on closed incidents.',
        );
      }

      const comment = await repository.insertComment(
        {
          scope,
          venueId,
          incidentId,
          authorId: actorId,
          body: String(input.body).trim(),
        },
        client,
      );
      if (!comment) {
        throw incidentNotFound();
      }

      await repository.insertAuditLog(
        {
          actorId,
          action: INCIDENT_AUDIT_ACTIONS.COMMENTED,
          entityType: 'incident',
          entityId: incidentId,
          details: {
            changedFields: ['comments'],
            before: null,
            after: {
              commentId: comment.id,
              authorId: actorId,
            },
          },
          ip,
        },
        client,
      );

      return comment;
    });
  }

  return {
    createIncident,
    listIncidents,
    getIncident,
    getTimeline,
    updateIncident,
    assignIncident,
    transitionIncident,
    addComment,
  };
}
