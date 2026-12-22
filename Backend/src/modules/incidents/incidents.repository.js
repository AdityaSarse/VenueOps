import { assertVenueScope, venueScopeClause } from '../../lib/venueScope.js';

const INCIDENT_COLUMNS = `
  id,
  venue_id,
  location_id,
  type,
  severity,
  status,
  title,
  description,
  reporter_id,
  assigned_team_id,
  assigned_user_id,
  idempotency_key,
  resolution_note,
  status_reason,
  created_at,
  updated_at,
  resolved_at,
  closed_at,
  cancelled_at
`;

const COMMENT_COLUMNS = `
  id,
  incident_id,
  author_id,
  body,
  created_at
`;

const INCIDENT_EDIT_COLUMNS = Object.freeze({
  title: 'title',
  description: 'description',
});

const INCIDENT_STATUS_COLUMNS = Object.freeze({
  status: 'status',
  statusReason: 'status_reason',
  resolutionNote: 'resolution_note',
  assignedTeamId: 'assigned_team_id',
  assignedUserId: 'assigned_user_id',
  resolvedAt: 'resolved_at',
  closedAt: 'closed_at',
  cancelledAt: 'cancelled_at',
});

function mapIncident(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    venueId: row.venue_id,
    locationId: row.location_id,
    type: row.type,
    severity: row.severity,
    status: row.status,
    title: row.title,
    description: row.description,
    reporterId: row.reporter_id,
    assignedTeamId: row.assigned_team_id,
    assignedUserId: row.assigned_user_id,
    idempotencyKey: row.idempotency_key,
    resolutionNote: row.resolution_note,
    statusReason: row.status_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at,
    closedAt: row.closed_at,
    cancelledAt: row.cancelled_at,
  };
}

function mapVenue(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    isActive: row.is_active,
  };
}

function mapLocation(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    isActive: row.is_active,
  };
}

function mapTeam(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    isActive: row.is_active,
  };
}

function mapTeamMember(row) {
  if (!row) {
    return null;
  }

  return {
    userId: row.user_id,
  };
}

function mapComment(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    incidentId: row.incident_id,
    authorId: row.author_id,
    body: row.body,
    createdAt: row.created_at,
  };
}

function mapTimelineEntry(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    actorId: row.actor_id,
    action: row.action,
    details: row.details,
    createdAt: row.created_at,
  };
}

function visibilityClause(viewer, values) {
  const params = [...values];

  if (!viewer || typeof viewer.role !== 'string') {
    return { sql: 'FALSE', values: params };
  }

  if (viewer.role === 'admin' || viewer.role === 'manager') {
    return { sql: 'TRUE', values: params };
  }

  if (typeof viewer.id !== 'string') {
    return { sql: 'FALSE', values: params };
  }

  if (viewer.role === 'responder') {
    params.push(viewer.id);
    return {
      sql: `EXISTS (
        SELECT 1
        FROM team_members tm
        WHERE tm.team_id = i.assigned_team_id
          AND tm.user_id = $${params.length}
      )`,
      values: params,
    };
  }

  if (viewer.role === 'reporter') {
    params.push(viewer.id);
    return {
      sql: `i.reporter_id = $${params.length}`,
      values: params,
    };
  }

  return { sql: 'FALSE', values: params };
}

function escapeLikePattern(value) {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function buildIncidentSearchPattern(value) {
  return `%${escapeLikePattern(value)}%`;
}

export function createIncidentsRepository({ pool }) {
  async function withTransaction(fn) {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (_rollbackError) {
        void _rollbackError;
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function findVenueForIncidentRead({ scope, venueId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, { column: 'v.id', values: [venueId] });
    const { rows } = await db.query(
      `SELECT v.id, v.is_active
       FROM venues v
       WHERE v.id = $1
         AND ${scoped.sql}
       LIMIT 1`,
      scoped.values,
    );
    return mapVenue(rows[0]);
  }

  async function findVenueForIncidentWrite({ scope, venueId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, { column: 'v.id', values: [venueId] });
    const { rows } = await db.query(
      `SELECT v.id, v.is_active
       FROM venues v
       WHERE v.id = $1
         AND ${scoped.sql}
       LIMIT 1
       FOR SHARE`,
      scoped.values,
    );
    return mapVenue(rows[0]);
  }

  async function findLocationForIncidentCreate(
    { scope, venueId, locationId },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'l.venue_id',
      values: [venueId, locationId],
    });
    const { rows } = await db.query(
      `SELECT l.id, l.is_active
       FROM locations l
       WHERE l.venue_id = $1
         AND l.id = $2
         AND ${scoped.sql}
       LIMIT 1
       FOR SHARE`,
      scoped.values,
    );
    return mapLocation(rows[0]);
  }

  async function findIncidentById(
    { scope, venueId, incidentId, viewer },
    db = pool,
  ) {
    assertVenueScope(scope);

    const visibility = visibilityClause(viewer, [venueId, incidentId]);
    const scoped = venueScopeClause(scope, {
      column: 'i.venue_id',
      values: visibility.values,
    });
    const { rows } = await db.query(
      `SELECT ${INCIDENT_COLUMNS}
       FROM incidents i
       WHERE i.venue_id = $1
         AND i.id = $2
         AND ${visibility.sql}
         AND ${scoped.sql}
       LIMIT 1`,
      scoped.values,
    );
    return mapIncident(rows[0]);
  }

  async function lockIncidentForWrite(
    { scope, venueId, incidentId },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'i.venue_id',
      values: [venueId, incidentId],
    });
    const { rows } = await db.query(
      `SELECT ${INCIDENT_COLUMNS}
       FROM incidents i
       WHERE i.venue_id = $1
         AND i.id = $2
         AND ${scoped.sql}
       LIMIT 1
       FOR UPDATE`,
      scoped.values,
    );
    return mapIncident(rows[0]);
  }

  async function listIncidents(
    { scope, venueId, viewer, filters = {}, cursor, limit },
    db = pool,
  ) {
    assertVenueScope(scope);

    const clauses = ['i.venue_id = $1'];
    const values = [venueId];

    if (filters.status) {
      values.push(filters.status);
      clauses.push(`i.status = $${values.length}`);
    }

    if (filters.type) {
      values.push(filters.type);
      clauses.push(`i.type = $${values.length}`);
    }

    if (filters.severity) {
      values.push(filters.severity);
      clauses.push(`i.severity = $${values.length}`);
    }

    if (filters.locationId) {
      values.push(filters.locationId);
      clauses.push(`i.location_id = $${values.length}`);
    }

    if (filters.teamId) {
      values.push(filters.teamId);
      clauses.push(`i.assigned_team_id = $${values.length}`);
    }

    if (filters.reporterId) {
      values.push(filters.reporterId);
      clauses.push(`i.reporter_id = $${values.length}`);
    }

    if (filters.from) {
      values.push(filters.from);
      clauses.push(`i.created_at >= $${values.length}::timestamptz`);
    }

    if (filters.to) {
      values.push(filters.to);
      clauses.push(`i.created_at <= $${values.length}::timestamptz`);
    }

    if (filters.q) {
      values.push(buildIncidentSearchPattern(filters.q));
      clauses.push(
        `(i.title ILIKE $${values.length} ESCAPE '\\'
          OR i.description ILIKE $${values.length} ESCAPE '\\')`,
      );
    }

    if (cursor) {
      values.push(cursor.createdAt);
      const createdAtParam = values.length;
      values.push(cursor.id);
      const idParam = values.length;
      clauses.push(
        `(i.created_at, i.id) < ($${createdAtParam}::timestamptz, $${idParam}::uuid)`,
      );
    }

    const visibility = visibilityClause(viewer, values);
    const scoped = venueScopeClause(scope, {
      column: 'i.venue_id',
      values: visibility.values,
    });
    clauses.push(visibility.sql);
    clauses.push(scoped.sql);

    const params = [...scoped.values];
    params.push(limit + 1);

    const { rows } = await db.query(
      `SELECT ${INCIDENT_COLUMNS}
       FROM incidents i
       WHERE ${clauses.join(' AND ')}
       ORDER BY i.created_at DESC, i.id DESC
       LIMIT $${params.length}`,
      params,
    );
    return rows.map(mapIncident);
  }

  async function findIncidentByIdempotencyKey(
    { scope, venueId, reporterId, idempotencyKey },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'i.venue_id',
      values: [reporterId, idempotencyKey, venueId],
    });
    const { rows } = await db.query(
      `SELECT ${INCIDENT_COLUMNS}
       FROM incidents i
       WHERE i.reporter_id = $1
         AND i.idempotency_key = $2
         AND i.venue_id = $3
         AND ${scoped.sql}
       LIMIT 1`,
      scoped.values,
    );
    return mapIncident(rows[0]);
  }

  async function createIncidentIdempotent(
    {
      scope,
      venueId,
      locationId,
      type,
      severity,
      title,
      description,
      reporterId,
      idempotencyKey,
    },
    db = pool,
  ) {
    assertVenueScope(scope);

    const { rows } = await db.query(
      `INSERT INTO incidents
         (venue_id, location_id, type, severity, title, description,
          reporter_id, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (reporter_id, idempotency_key)
         WHERE idempotency_key IS NOT NULL
         DO NOTHING
       RETURNING ${INCIDENT_COLUMNS}`,
      [
        venueId,
        locationId,
        type,
        severity,
        title,
        description,
        reporterId,
        idempotencyKey,
      ],
    );

    if (rows[0]) {
      return { incident: mapIncident(rows[0]), inserted: true };
    }

    const existing = await findIncidentByIdempotencyKey(
      { scope, venueId, reporterId, idempotencyKey },
      db,
    );
    return { incident: existing, inserted: false };
  }

  async function updateIncident(
    { scope, venueId, incidentId, changes },
    db = pool,
  ) {
    assertVenueScope(scope);

    const sets = [];
    const values = [];

    for (const [key, column] of Object.entries(INCIDENT_EDIT_COLUMNS)) {
      if (Object.hasOwn(changes, key)) {
        values.push(changes[key]);
        sets.push(`${column} = $${values.length}`);
      }
    }

    if (sets.length === 0) {
      const scoped = venueScopeClause(scope, {
        column: 'venue_id',
        values: [venueId, incidentId],
      });
      const { rows } = await db.query(
        `SELECT ${INCIDENT_COLUMNS}
         FROM incidents
         WHERE venue_id = $1
           AND id = $2
           AND ${scoped.sql}
         LIMIT 1`,
        scoped.values,
      );
      return mapIncident(rows[0]);
    }

    values.push(venueId);
    const venueParam = values.length;
    values.push(incidentId);
    const incidentParam = values.length;

    const scoped = venueScopeClause(scope, {
      column: 'venue_id',
      values,
    });
    const { rows } = await db.query(
      `UPDATE incidents
       SET ${sets.join(', ')}
       WHERE venue_id = $${venueParam}
         AND id = $${incidentParam}
         AND ${scoped.sql}
       RETURNING ${INCIDENT_COLUMNS}`,
      scoped.values,
    );
    return mapIncident(rows[0]);
  }

  async function updateIncidentStatus(
    { scope, venueId, incidentId, changes },
    db = pool,
  ) {
    assertVenueScope(scope);

    const sets = [];
    const values = [];

    for (const [key, column] of Object.entries(INCIDENT_STATUS_COLUMNS)) {
      if (Object.hasOwn(changes, key)) {
        values.push(changes[key]);
        sets.push(`${column} = $${values.length}`);
      }
    }

    if (sets.length === 0) {
      const scoped = venueScopeClause(scope, {
        column: 'venue_id',
        values: [venueId, incidentId],
      });
      const { rows } = await db.query(
        `SELECT ${INCIDENT_COLUMNS}
         FROM incidents
         WHERE venue_id = $1
           AND id = $2
           AND ${scoped.sql}
         LIMIT 1`,
        scoped.values,
      );
      return mapIncident(rows[0]);
    }

    values.push(venueId);
    const venueParam = values.length;
    values.push(incidentId);
    const incidentParam = values.length;

    const scoped = venueScopeClause(scope, {
      column: 'venue_id',
      values,
    });
    const { rows } = await db.query(
      `UPDATE incidents
       SET ${sets.join(', ')}
       WHERE venue_id = $${venueParam}
         AND id = $${incidentParam}
         AND ${scoped.sql}
       RETURNING ${INCIDENT_COLUMNS}`,
      scoped.values,
    );
    return mapIncident(rows[0]);
  }

  async function findTeamForAssignment(
    { scope, venueId, teamId },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 't.venue_id',
      values: [venueId, teamId],
    });
    const { rows } = await db.query(
      `SELECT t.id, t.is_active
       FROM teams t
       WHERE t.venue_id = $1
         AND t.id = $2
         AND ${scoped.sql}
       LIMIT 1
       FOR SHARE`,
      scoped.values,
    );
    return mapTeam(rows[0]);
  }

  async function findTeamMemberForAssignment(
    { scope, venueId, teamId, userId },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 't.venue_id',
      values: [venueId, teamId, userId],
    });
    const { rows } = await db.query(
      `SELECT tm.user_id
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       JOIN users u ON u.id = tm.user_id
       WHERE t.venue_id = $1
         AND t.id = $2
         AND tm.user_id = $3
         AND ${scoped.sql}
         AND u.is_active = true
         AND u.role IN ('responder', 'manager')
         AND EXISTS (
           SELECT 1
           FROM user_venues uv
           WHERE uv.user_id = u.id
             AND uv.venue_id = t.venue_id
         )
       LIMIT 1`,
      scoped.values,
    );
    return mapTeamMember(rows[0]);
  }

  async function insertComment(
    { scope, venueId, incidentId, authorId, body },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'i.venue_id',
      values: [venueId, incidentId, authorId, body],
    });
    const { rows } = await db.query(
      `INSERT INTO incident_comments (incident_id, author_id, body)
       SELECT i.id, $3, $4
       FROM incidents i
       WHERE i.venue_id = $1
         AND i.id = $2
         AND ${scoped.sql}
       RETURNING ${COMMENT_COLUMNS}`,
      scoped.values,
    );
    return mapComment(rows[0]);
  }

  async function listComments({ scope, venueId, incidentId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'i.venue_id',
      values: [venueId, incidentId],
    });
    const { rows } = await db.query(
      `SELECT c.id, c.incident_id, c.author_id, c.body, c.created_at
       FROM incident_comments c
       JOIN incidents i ON i.id = c.incident_id
       WHERE i.venue_id = $1
         AND i.id = $2
         AND ${scoped.sql}
       ORDER BY c.created_at ASC, c.id ASC`,
      scoped.values,
    );
    return rows.map(mapComment);
  }

  async function listTimeline({ scope, venueId, incidentId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'i.venue_id',
      values: [venueId, incidentId],
    });
    const { rows } = await db.query(
      `SELECT a.id, a.actor_id, a.action, a.details, a.created_at
       FROM audit_log a
       JOIN incidents i ON i.id = a.entity_id
       WHERE a.entity_type = 'incident'
         AND i.venue_id = $1
         AND i.id = $2
         AND ${scoped.sql}
       ORDER BY a.created_at ASC, a.id ASC`,
      scoped.values,
    );
    return rows.map(mapTimelineEntry);
  }

  async function insertAuditLog(
    {
      actorId = null,
      action,
      entityType = null,
      entityId = null,
      details = {},
      ip = null,
    },
    db = pool,
  ) {
    const { rows } = await db.query(
      `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, details, ip)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [actorId, action, entityType, entityId, details, ip || null],
    );
    return rows[0]?.id ?? null;
  }

  return {
    withTransaction,
    findVenueForIncidentRead,
    findVenueForIncidentWrite,
    findLocationForIncidentCreate,
    findIncidentById,
    lockIncidentForWrite,
    listIncidents,
    findIncidentByIdempotencyKey,
    createIncidentIdempotent,
    updateIncident,
    updateIncidentStatus,
    findTeamForAssignment,
    findTeamMemberForAssignment,
    insertComment,
    listComments,
    listTimeline,
    insertAuditLog,
  };
}
