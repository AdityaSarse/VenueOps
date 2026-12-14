import { assertVenueScope, venueScopeClause } from '../../lib/venueScope.js';

const VENUE_COLUMNS = `
  id,
  name,
  address,
  timezone,
  is_active,
  created_at,
  updated_at
`;

const VENUE_UPDATE_COLUMNS = Object.freeze({
  name: 'name',
  address: 'address',
  timezone: 'timezone',
  isActive: 'is_active',
});

const NAME_TAKEN_CONSTRAINT = 'venues_name_lower_key';

export class VenueNameConflictError extends Error {
  constructor() {
    super('Venue name already exists.');
    this.name = 'VenueNameConflictError';
  }
}

function mapVenue(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    address: row.address,
    timezone: row.timezone,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function escapeLike(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function nullIfBlank(value) {
  return value === undefined || value === null || value === '' ? null : value;
}

export function createVenuesRepository({ pool }) {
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

  async function findVenueByName(name, { excludeId = null, db = pool } = {}) {
    const values = [name];
    let excludeClause = '';

    if (excludeId) {
      values.push(excludeId);
      excludeClause = 'AND id <> $2::uuid';
    }

    const { rows } = await db.query(
      `SELECT id
       FROM venues
       WHERE lower(btrim(name)) = lower(btrim($1))
       ${excludeClause}
       LIMIT 1`,
      values,
    );
    return rows[0]?.id ?? null;
  }

  async function createVenue({ name, address, timezone, isActive = true }, db = pool) {
    try {
      const { rows } = await db.query(
        `INSERT INTO venues (name, address, timezone, is_active)
         VALUES ($1, $2, $3, $4)
         RETURNING ${VENUE_COLUMNS}`,
        [name, address, timezone, isActive],
      );
      return mapVenue(rows[0]);
    } catch (error) {
      if (error?.code === '23505' && error.constraint === NAME_TAKEN_CONSTRAINT) {
        throw new VenueNameConflictError();
      }
      throw error;
    }
  }

  async function listVenues({ scope, filters, cursor, limit }, db = pool) {
    assertVenueScope(scope);

    const clauses = [];
    const values = [];

    if (filters.active !== undefined) {
      values.push(filters.active);
      clauses.push(`v.is_active = $${values.length}`);
    }

    if (filters.search) {
      values.push(`%${escapeLike(filters.search)}%`);
      clauses.push(
        `(v.name ILIKE $${values.length} ESCAPE '\\' OR COALESCE(v.address, '') ILIKE $${values.length} ESCAPE '\\')`,
      );
    }

    if (cursor) {
      values.push(cursor.createdAt);
      const createdAtParam = values.length;
      values.push(cursor.id);
      const idParam = values.length;
      clauses.push(
        `(v.created_at, v.id) < ($${createdAtParam}::timestamptz, $${idParam}::uuid)`,
      );
    }

    const scoped = venueScopeClause(scope, { column: 'v.id', values });
    clauses.push(scoped.sql);

    const params = [...scoped.values];
    params.push(limit + 1);

    const { rows } = await db.query(
      `SELECT ${VENUE_COLUMNS}
       FROM venues v
       WHERE ${clauses.join(' AND ')}
       ORDER BY v.created_at DESC, v.id DESC
       LIMIT $${params.length}`,
      params,
    );

    return rows.map(mapVenue);
  }

  async function findVenueById({ scope, venueId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, { column: 'v.id', values: [venueId] });
    const activeClause = scope.isGlobal ? '' : 'AND v.is_active = true';
    const { rows } = await db.query(
      `SELECT ${VENUE_COLUMNS}
       FROM venues v
       WHERE v.id = $1
         AND ${scoped.sql}
         ${activeClause}
       LIMIT 1`,
      scoped.values,
    );

    return mapVenue(rows[0]);
  }

  async function findVenueForUpdate({ scope, venueId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, { column: 'v.id', values: [venueId] });
    const activeClause = scope.isGlobal ? '' : 'AND v.is_active = true';
    const { rows } = await db.query(
      `SELECT ${VENUE_COLUMNS}
       FROM venues v
       WHERE v.id = $1
         AND ${scoped.sql}
         ${activeClause}
       FOR UPDATE`,
      scoped.values,
    );

    return mapVenue(rows[0]);
  }

  async function updateVenue(venueId, changes, db = pool) {
    const sets = [];
    const values = [];

    for (const [key, column] of Object.entries(VENUE_UPDATE_COLUMNS)) {
      if (Object.hasOwn(changes, key)) {
        values.push(changes[key]);
        sets.push(`${column} = $${values.length}`);
      }
    }

    if (sets.length === 0) {
      const { rows } = await db.query(
        `SELECT ${VENUE_COLUMNS} FROM venues WHERE id = $1 LIMIT 1`,
        [venueId],
      );
      return mapVenue(rows[0]);
    }

    values.push(venueId);

    try {
      const { rows } = await db.query(
        `UPDATE venues
         SET ${sets.join(', ')}
         WHERE id = $${values.length}
         RETURNING ${VENUE_COLUMNS}`,
        values,
      );
      return mapVenue(rows[0]);
    } catch (error) {
      if (error?.code === '23505' && error.constraint === NAME_TAKEN_CONSTRAINT) {
        throw new VenueNameConflictError();
      }
      throw error;
    }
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
      [actorId, action, entityType, entityId, details, nullIfBlank(ip)],
    );
    return rows[0]?.id ?? null;
  }

  return {
    withTransaction,
    findVenueByName,
    createVenue,
    listVenues,
    findVenueById,
    findVenueForUpdate,
    updateVenue,
    insertAuditLog,
  };
}
