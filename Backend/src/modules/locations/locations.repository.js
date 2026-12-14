import { assertVenueScope, venueScopeClause } from '../../lib/venueScope.js';

const LOCATION_COLUMNS = `
  id,
  venue_id,
  parent_id,
  name,
  kind,
  is_active,
  created_at,
  updated_at
`;

const LOCATION_UPDATE_COLUMNS = Object.freeze({
  name: 'name',
  kind: 'kind',
  parentId: 'parent_id',
  isActive: 'is_active',
});

const NAME_TAKEN_CONSTRAINT = 'locations_sibling_name_key';
const TREE_LOCK_NAMESPACE = 720261214;

export class LocationNameConflictError extends Error {
  constructor() {
    super('Location name already exists among siblings.');
    this.name = 'LocationNameConflictError';
  }
}

function mapLocation(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    venueId: row.venue_id,
    parentId: row.parent_id,
    name: row.name,
    kind: row.kind,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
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

export function createLocationsRepository({ pool }) {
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

  async function lockVenueTree({ scope, venueId }, db = pool) {
    assertVenueScope(scope);
    await db.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))', [
      TREE_LOCK_NAMESPACE,
      venueId,
    ]);
  }

  async function findVenueForLocationRead({ scope, venueId }, db = pool) {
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

  async function findVenueForLocationWrite({ scope, venueId }, db = pool) {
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

  async function findLocationById(
    { scope, venueId, locationId, includeInactive = false },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'l.venue_id',
      values: [venueId, locationId],
    });
    const activeClause = includeInactive ? '' : 'AND l.is_active = true';
    const { rows } = await db.query(
      `SELECT ${LOCATION_COLUMNS}
       FROM locations l
       WHERE l.venue_id = $1
         AND l.id = $2
         AND ${scoped.sql}
         ${activeClause}
       LIMIT 1`,
      scoped.values,
    );
    return mapLocation(rows[0]);
  }

  async function listLocations({ scope, venueId, filters, limit }, db = pool) {
    assertVenueScope(scope);

    const clauses = ['l.venue_id = $1'];
    const values = [venueId];

    if (filters.active === true) {
      clauses.push('l.is_active = true');
    }

    if (filters.kind) {
      values.push(filters.kind);
      clauses.push(`l.kind = $${values.length}`);
    }

    const scoped = venueScopeClause(scope, { column: 'l.venue_id', values });
    clauses.push(scoped.sql);

    const params = [...scoped.values];
    params.push(limit + 1);

    const { rows } = await db.query(
      `SELECT ${LOCATION_COLUMNS}
       FROM locations l
       WHERE ${clauses.join(' AND ')}
       ORDER BY l.name ASC, l.id ASC
       LIMIT $${params.length}`,
      params,
    );
    return rows.map(mapLocation);
  }

  async function findLocationForUpdate({ scope, venueId, locationId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'l.venue_id',
      values: [venueId, locationId],
    });
    const { rows } = await db.query(
      `SELECT ${LOCATION_COLUMNS}
       FROM locations l
       WHERE l.venue_id = $1
         AND l.id = $2
         AND ${scoped.sql}
       LIMIT 1
       FOR UPDATE`,
      scoped.values,
    );
    return mapLocation(rows[0]);
  }

  async function findParentForWrite({ scope, venueId, parentId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'l.venue_id',
      values: [venueId, parentId],
    });
    const { rows } = await db.query(
      `SELECT ${LOCATION_COLUMNS}
       FROM locations l
       WHERE l.venue_id = $1
         AND l.id = $2
         AND ${scoped.sql}
       LIMIT 1
       FOR KEY SHARE`,
      scoped.values,
    );
    return mapLocation(rows[0]);
  }

  async function getParentDepth({ scope, venueId, locationId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'l.venue_id',
      values: [venueId, locationId],
    });
    const { rows } = await db.query(
      `WITH RECURSIVE ancestors AS (
         SELECT l.id, l.parent_id, 1 AS depth
         FROM locations l
         WHERE l.venue_id = $1
           AND l.id = $2
           AND ${scoped.sql}
         UNION ALL
         SELECT l.id, l.parent_id, a.depth + 1
         FROM locations l
         JOIN ancestors a ON l.id = a.parent_id
         WHERE l.venue_id = $1
       )
       SELECT max(depth)::int AS depth FROM ancestors`,
      scoped.values,
    );
    return rows[0]?.depth ?? null;
  }

  async function getSubtreeHeight({ scope, venueId, locationId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'l.venue_id',
      values: [venueId, locationId],
    });
    const { rows } = await db.query(
      `WITH RECURSIVE tree AS (
         SELECT l.id, 0 AS height
         FROM locations l
         WHERE l.venue_id = $1
           AND l.id = $2
           AND ${scoped.sql}
         UNION ALL
         SELECT l.id, tree.height + 1
         FROM locations l
         JOIN tree ON l.parent_id = tree.id
         WHERE l.venue_id = $1
       )
       SELECT max(height)::int AS height FROM tree`,
      scoped.values,
    );
    return rows[0]?.height ?? null;
  }

  async function isInSubtree(
    { scope, venueId, locationId, candidateId },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'l.venue_id',
      values: [venueId, locationId, candidateId],
    });
    const { rows } = await db.query(
      `WITH RECURSIVE tree AS (
         SELECT l.id
         FROM locations l
         WHERE l.venue_id = $1
           AND l.id = $2
           AND ${scoped.sql}
         UNION ALL
         SELECT l.id
         FROM locations l
         JOIN tree ON l.parent_id = tree.id
         WHERE l.venue_id = $1
       )
       SELECT EXISTS(SELECT 1 FROM tree WHERE id = $3) AS in_subtree`,
      scoped.values,
    );
    return Boolean(rows[0]?.in_subtree);
  }

  async function createLocation(
    { scope, venueId, parentId, name, kind, isActive = true },
    db = pool,
  ) {
    assertVenueScope(scope);

    try {
      const { rows } = await db.query(
        `INSERT INTO locations (venue_id, parent_id, name, kind, is_active)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING ${LOCATION_COLUMNS}`,
        [venueId, parentId, name, kind, isActive],
      );
      return mapLocation(rows[0]);
    } catch (error) {
      if (error?.code === '23505' && error.constraint === NAME_TAKEN_CONSTRAINT) {
        throw new LocationNameConflictError();
      }
      throw error;
    }
  }

  async function updateLocation(
    { scope, venueId, locationId, changes },
    db = pool,
  ) {
    assertVenueScope(scope);

    const sets = [];
    const values = [];

    for (const [key, column] of Object.entries(LOCATION_UPDATE_COLUMNS)) {
      if (Object.hasOwn(changes, key)) {
        values.push(changes[key]);
        sets.push(`${column} = $${values.length}`);
      }
    }

    if (sets.length === 0) {
      const scoped = venueScopeClause(scope, {
        column: 'venue_id',
        values: [venueId, locationId],
      });
      const { rows } = await db.query(
        `SELECT ${LOCATION_COLUMNS}
         FROM locations
         WHERE venue_id = $1
           AND id = $2
           AND ${scoped.sql}
         LIMIT 1`,
        scoped.values,
      );
      return mapLocation(rows[0]);
    }

    values.push(venueId);
    const venueParam = values.length;
    values.push(locationId);
    const locationParam = values.length;

    const scoped = venueScopeClause(scope, { column: 'venue_id', values });
    try {
      const { rows } = await db.query(
        `UPDATE locations
         SET ${sets.join(', ')}
         WHERE venue_id = $${venueParam}
           AND id = $${locationParam}
           AND ${scoped.sql}
         RETURNING ${LOCATION_COLUMNS}`,
        scoped.values,
      );
      return mapLocation(rows[0]);
    } catch (error) {
      if (error?.code === '23505' && error.constraint === NAME_TAKEN_CONSTRAINT) {
        throw new LocationNameConflictError();
      }
      throw error;
    }
  }

  async function deactivateSubtree(
    { scope, venueId, locationId },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'l.venue_id',
      values: [venueId, locationId],
    });
    const { rows } = await db.query(
      `WITH RECURSIVE tree AS (
         SELECT l.id
         FROM locations l
         WHERE l.venue_id = $1
           AND l.id = $2
           AND ${scoped.sql}
         UNION ALL
         SELECT l.id
         FROM locations l
         JOIN tree ON l.parent_id = tree.id
         WHERE l.venue_id = $1
       )
       UPDATE locations
       SET is_active = false
       WHERE id IN (SELECT id FROM tree)
         AND is_active = true
       RETURNING id`,
      scoped.values,
    );
    return rows.length;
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
    lockVenueTree,
    findVenueForLocationRead,
    findVenueForLocationWrite,
    findLocationById,
    listLocations,
    findLocationForUpdate,
    findParentForWrite,
    getParentDepth,
    getSubtreeHeight,
    isInSubtree,
    createLocation,
    updateLocation,
    deactivateSubtree,
    insertAuditLog,
  };
}
