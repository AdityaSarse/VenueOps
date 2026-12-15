import { assertVenueScope, venueScopeClause } from '../../lib/venueScope.js';

const TEAM_COLUMNS = `
  id,
  venue_id,
  name,
  type,
  is_active,
  created_at,
  updated_at
`;

const TEAM_UPDATE_COLUMNS = Object.freeze({
  name: 'name',
  type: 'type',
  isActive: 'is_active',
});

const TEAM_NAME_CONSTRAINT = 'teams_venue_name_key';
const TEAM_MEMBER_PRIMARY_KEY_CONSTRAINT = 'team_members_pkey';

export class TeamNameConflictError extends Error {
  constructor() {
    super('Team name already exists in this venue.');
    this.name = 'TeamNameConflictError';
  }
}

export class AlreadyMemberError extends Error {
  constructor() {
    super('User is already a member of this team.');
    this.name = 'AlreadyMemberError';
  }
}

function mapTeam(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    venueId: row.venue_id,
    name: row.name,
    type: row.type,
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

function mapMember(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    role: row.role,
    email: row.email,
    isLead: row.is_lead,
  };
}

function mapMembership(row) {
  if (!row) {
    return null;
  }

  return {
    userId: row.user_id,
    isLead: row.is_lead,
  };
}

function mapEligibleUser(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    isActive: row.is_active,
    inVenue: Boolean(row.in_venue),
  };
}

function mapCleanupUser(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    role: row.role,
    isActive: row.is_active,
  };
}

export function createTeamsRepository({ pool }) {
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

  async function findVenueForTeamRead({ scope, venueId }, db = pool) {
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

  async function findVenueForTeamWrite({ scope, venueId }, db = pool) {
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

  async function findTeamById(
    { scope, venueId, teamId, includeInactive = false },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 't.venue_id',
      values: [venueId, teamId],
    });
    const activeClause = includeInactive ? '' : 'AND t.is_active = true';
    const { rows } = await db.query(
      `SELECT ${TEAM_COLUMNS}
       FROM teams t
       WHERE t.venue_id = $1
         AND t.id = $2
         AND ${scoped.sql}
         ${activeClause}
       LIMIT 1`,
      scoped.values,
    );
    return mapTeam(rows[0]);
  }

  async function listTeams({ scope, venueId, filters, cursor, limit }, db = pool) {
    assertVenueScope(scope);

    const clauses = ['t.venue_id = $1'];
    const values = [venueId];

    if (filters.active !== undefined) {
      values.push(filters.active);
      clauses.push(`t.is_active = $${values.length}`);
    }

    if (filters.type) {
      values.push(filters.type);
      clauses.push(`t.type = $${values.length}`);
    }

    if (cursor) {
      values.push(cursor.createdAt);
      const createdAtParam = values.length;
      values.push(cursor.id);
      const idParam = values.length;
      clauses.push(
        `(t.created_at, t.id) < ($${createdAtParam}::timestamptz, $${idParam}::uuid)`,
      );
    }

    const scoped = venueScopeClause(scope, { column: 't.venue_id', values });
    clauses.push(scoped.sql);

    const params = [...scoped.values];
    params.push(limit + 1);

    const { rows } = await db.query(
      `SELECT ${TEAM_COLUMNS}
       FROM teams t
       WHERE ${clauses.join(' AND ')}
       ORDER BY t.created_at DESC, t.id DESC
       LIMIT $${params.length}`,
      params,
    );
    return rows.map(mapTeam);
  }

  async function lockTeamForWrite({ scope, venueId, teamId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 't.venue_id',
      values: [venueId, teamId],
    });
    const { rows } = await db.query(
      `SELECT ${TEAM_COLUMNS}
       FROM teams t
       WHERE t.venue_id = $1
         AND t.id = $2
         AND ${scoped.sql}
       LIMIT 1
       FOR UPDATE`,
      scoped.values,
    );
    return mapTeam(rows[0]);
  }

  async function listTeamMembers({ scope, venueId, teamId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 't.venue_id',
      values: [venueId, teamId],
    });
    const { rows } = await db.query(
      `SELECT u.id, u.name, u.role, u.email, tm.is_lead
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       JOIN users u ON u.id = tm.user_id
       WHERE t.venue_id = $1
         AND t.id = $2
         AND ${scoped.sql}
         AND u.is_active = true
         AND u.role IN ('responder', 'manager')
         AND EXISTS (
           SELECT 1
           FROM user_venues uv
           WHERE uv.user_id = u.id
             AND uv.venue_id = t.venue_id
         )
       ORDER BY tm.is_lead DESC, u.name ASC, u.id ASC`,
      scoped.values,
    );
    return rows.map(mapMember);
  }

  async function findMembership({ scope, venueId, teamId, userId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 't.venue_id',
      values: [venueId, teamId, userId],
    });
    const { rows } = await db.query(
      `SELECT tm.user_id, tm.is_lead
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE t.venue_id = $1
         AND t.id = $2
         AND tm.user_id = $3
         AND ${scoped.sql}
       LIMIT 1`,
      scoped.values,
    );
    return mapMembership(rows[0]);
  }

  async function findCountedMembership(
    { scope, venueId, teamId, userId },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 't.venue_id',
      values: [venueId, teamId, userId],
    });
    const { rows } = await db.query(
      `SELECT u.id, u.name, u.role, u.email, tm.is_lead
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
    return mapMember(rows[0]);
  }

  async function lockUserForMembership({ userId }, db = pool) {
    const { rows } = await db.query(
      `SELECT id
       FROM users
       WHERE id = $1
       LIMIT 1
       FOR SHARE`,
      [userId],
    );
    return rows[0]?.id ?? null;
  }

  async function findEligibleUserForMembership(
    { scope, venueId, userId },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 'uv.venue_id',
      values: [userId, venueId],
    });
    const { rows } = await db.query(
      `SELECT u.id,
              u.name,
              u.email,
              u.role,
              u.is_active,
              EXISTS (
                SELECT 1
                FROM user_venues uv
                WHERE uv.user_id = u.id
                  AND uv.venue_id = $2
                  AND ${scoped.sql}
              ) AS in_venue
       FROM users u
       WHERE u.id = $1
       LIMIT 1
       FOR SHARE`,
      scoped.values,
    );
    return mapEligibleUser(rows[0]);
  }

  async function createTeam(
    { scope, venueId, name, type, isActive = true },
    db = pool,
  ) {
    assertVenueScope(scope);

    try {
      const { rows } = await db.query(
        `INSERT INTO teams (venue_id, name, type, is_active)
         VALUES ($1, $2, $3, $4)
         RETURNING ${TEAM_COLUMNS}`,
        [venueId, name, type, isActive],
      );
      return mapTeam(rows[0]);
    } catch (error) {
      if (error?.code === '23505' && error.constraint === TEAM_NAME_CONSTRAINT) {
        throw new TeamNameConflictError();
      }
      throw error;
    }
  }

  async function updateTeam({ scope, venueId, teamId, changes }, db = pool) {
    assertVenueScope(scope);

    const sets = [];
    const values = [];

    for (const [key, column] of Object.entries(TEAM_UPDATE_COLUMNS)) {
      if (Object.hasOwn(changes, key)) {
        values.push(changes[key]);
        sets.push(`${column} = $${values.length}`);
      }
    }

    if (sets.length === 0) {
      const scoped = venueScopeClause(scope, {
        column: 'venue_id',
        values: [venueId, teamId],
      });
      const { rows } = await db.query(
        `SELECT ${TEAM_COLUMNS}
         FROM teams
         WHERE venue_id = $1
           AND id = $2
           AND ${scoped.sql}
         LIMIT 1`,
        scoped.values,
      );
      return mapTeam(rows[0]);
    }

    values.push(venueId);
    const venueParam = values.length;
    values.push(teamId);
    const teamParam = values.length;

    const scoped = venueScopeClause(scope, { column: 'venue_id', values });
    try {
      const { rows } = await db.query(
        `UPDATE teams
         SET ${sets.join(', ')}
         WHERE venue_id = $${venueParam}
           AND id = $${teamParam}
           AND ${scoped.sql}
         RETURNING ${TEAM_COLUMNS}`,
        scoped.values,
      );
      return mapTeam(rows[0]);
    } catch (error) {
      if (error?.code === '23505' && error.constraint === TEAM_NAME_CONSTRAINT) {
        throw new TeamNameConflictError();
      }
      throw error;
    }
  }

  async function insertTeamMember(
    { scope, venueId, teamId, userId, isLead },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 't.venue_id',
      values: [venueId, teamId, userId, isLead],
    });

    try {
      const { rows } = await db.query(
        `INSERT INTO team_members (team_id, user_id, is_lead)
         SELECT t.id, $3, $4
         FROM teams t
         WHERE t.venue_id = $1
           AND t.id = $2
           AND ${scoped.sql}
         RETURNING team_id, user_id, is_lead`,
        scoped.values,
      );
      return mapMembership(rows[0]);
    } catch (error) {
      if (
        error?.code === '23505' &&
        error.constraint === TEAM_MEMBER_PRIMARY_KEY_CONSTRAINT
      ) {
        throw new AlreadyMemberError();
      }
      throw error;
    }
  }

  async function clearTeamLead({ scope, venueId, teamId }, db = pool) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 't.venue_id',
      values: [venueId, teamId],
    });
    const { rows } = await db.query(
      `UPDATE team_members tm
       SET is_lead = false
       FROM teams t
       WHERE tm.team_id = t.id
         AND t.venue_id = $1
         AND t.id = $2
         AND ${scoped.sql}
         AND tm.is_lead = true
       RETURNING tm.user_id`,
      scoped.values,
    );
    return rows.map((row) => row.user_id);
  }

  async function setTeamMemberLead(
    { scope, venueId, teamId, userId, isLead },
    db = pool,
  ) {
    assertVenueScope(scope);

    const values = [isLead, venueId, teamId, userId];
    const scoped = venueScopeClause(scope, { column: 't.venue_id', values });
    const { rows } = await db.query(
      `UPDATE team_members tm
       SET is_lead = $1
       FROM teams t
       WHERE tm.team_id = t.id
         AND t.venue_id = $2
         AND t.id = $3
         AND tm.user_id = $4
         AND ${scoped.sql}
       RETURNING tm.user_id, tm.is_lead`,
      scoped.values,
    );
    return mapMembership(rows[0]);
  }

  async function deleteTeamMember(
    { scope, venueId, teamId, userId },
    db = pool,
  ) {
    assertVenueScope(scope);

    const scoped = venueScopeClause(scope, {
      column: 't.venue_id',
      values: [venueId, teamId, userId],
    });
    const { rows } = await db.query(
      `DELETE FROM team_members tm
       USING teams t
       WHERE tm.team_id = t.id
         AND t.venue_id = $1
         AND t.id = $2
         AND tm.user_id = $3
         AND ${scoped.sql}
       RETURNING tm.user_id, tm.is_lead`,
      scoped.values,
    );
    return mapMembership(rows[0]);
  }

  async function findUserForCleanup(userId, db = pool) {
    const { rows } = await db.query(
      `SELECT id, role, is_active
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [userId],
    );
    return mapCleanupUser(rows[0]);
  }

  async function deleteTeamMembershipsForCleanup(
    { userId, deleteAll, removedVenueIds = [] },
    db = pool,
  ) {
    const { rowCount } = await db.query(
      `DELETE FROM team_members tm
       USING teams t
       WHERE tm.team_id = t.id
         AND tm.user_id = $1
         AND ($2::boolean OR t.venue_id = ANY($3::uuid[]))`,
      [userId, deleteAll, removedVenueIds],
    );
    return rowCount;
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
    findVenueForTeamRead,
    findVenueForTeamWrite,
    findTeamById,
    listTeams,
    lockTeamForWrite,
    listTeamMembers,
    findMembership,
    findCountedMembership,
    lockUserForMembership,
    findEligibleUserForMembership,
    createTeam,
    updateTeam,
    insertTeamMember,
    clearTeamLead,
    setTeamMemberLead,
    deleteTeamMember,
    findUserForCleanup,
    deleteTeamMembershipsForCleanup,
    insertAuditLog,
  };
}
