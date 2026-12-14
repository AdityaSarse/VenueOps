const USER_COLUMNS = `
  id,
  name,
  email,
  password_hash,
  role,
  is_active,
  must_change_password,
  token_version,
  last_login_at,
  created_at,
  updated_at
`;

const USER_UPDATE_COLUMNS = Object.freeze({
  name: 'name',
  role: 'role',
  isActive: 'is_active',
});

const ROLE_MUTATION_LOCK_KEY = 720261212;

export class EmailConflictError extends Error {
  constructor() {
    super('Email already exists.');
    this.name = 'EmailConflictError';
  }
}

function mapUser(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    isActive: row.is_active,
    mustChangePassword: row.must_change_password,
    tokenVersion: row.token_version,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapVenue(row) {
  return {
    id: row.id,
    name: row.name,
  };
}

function normalizeVenueRows(rows) {
  return Array.isArray(rows) ? rows.map(mapVenue) : [];
}

function escapeLike(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function nullIfBlank(value) {
  return value === undefined || value === null || value === '' ? null : value;
}

export function createUsersRepository({ pool }) {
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

  async function findUserByEmail(email, db = pool) {
    const { rows } = await db.query(
      `SELECT ${USER_COLUMNS} FROM users WHERE email = $1 LIMIT 1`,
      [email],
    );
    return mapUser(rows[0]);
  }

  async function findUserById(userId, db = pool) {
    const { rows } = await db.query(
      `SELECT ${USER_COLUMNS} FROM users WHERE id = $1 LIMIT 1`,
      [userId],
    );
    return mapUser(rows[0]);
  }

  async function findUserForUpdate(userId, db = pool) {
    const { rows } = await db.query(
      `SELECT ${USER_COLUMNS} FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    return mapUser(rows[0]);
  }

  async function findUserWithVenues(userId, db = pool) {
    const { rows } = await db.query(
      `SELECT ${USER_COLUMNS},
         COALESCE(
           (
             SELECT json_agg(json_build_object('id', v.id, 'name', v.name) ORDER BY v.name, v.id)
             FROM user_venues uv
             JOIN venues v ON v.id = uv.venue_id
             WHERE uv.user_id = users.id
           ),
           '[]'::json
         ) AS venues
       FROM users
       WHERE users.id = $1
       LIMIT 1`,
      [userId],
    );

    const user = mapUser(rows[0]);
    if (!user) {
      return null;
    }

    return { ...user, venues: normalizeVenueRows(rows[0].venues) };
  }

  async function listUsers({ filters, cursor, limit }, db = pool) {
    const clauses = [];
    const values = [];

    if (filters.role) {
      values.push(filters.role);
      clauses.push(`u.role = $${values.length}`);
    }

    if (filters.venueId) {
      values.push(filters.venueId);
      clauses.push(
        `EXISTS (
           SELECT 1 FROM user_venues uv
           WHERE uv.user_id = u.id AND uv.venue_id = $${values.length}
         )`,
      );
    }

    if (filters.isActive !== undefined) {
      values.push(filters.isActive);
      clauses.push(`u.is_active = $${values.length}`);
    }

    if (filters.search) {
      values.push(`%${escapeLike(filters.search)}%`);
      clauses.push(
        `(u.name ILIKE $${values.length} ESCAPE '\\' OR u.email::text ILIKE $${values.length} ESCAPE '\\')`,
      );
    }

    if (cursor) {
      values.push(cursor.createdAt);
      const createdAtParam = values.length;
      values.push(cursor.id);
      const idParam = values.length;
      clauses.push(`(u.created_at, u.id) < ($${createdAtParam}::timestamptz, $${idParam}::uuid)`);
    }

    values.push(limit + 1);

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const { rows } = await db.query(
      `SELECT u.id,
              u.name,
              u.email,
              u.role,
              u.is_active,
              u.must_change_password,
              u.last_login_at,
              u.created_at,
              u.updated_at,
              COALESCE(
                (
                  SELECT json_agg(json_build_object('id', v.id, 'name', v.name) ORDER BY v.name, v.id)
                  FROM user_venues uv
                  JOIN venues v ON v.id = uv.venue_id
                  WHERE uv.user_id = u.id
                ),
                '[]'::json
              ) AS venues
       FROM users u
       ${where}
       ORDER BY u.created_at DESC, u.id DESC
       LIMIT $${values.length}`,
      values,
    );

    return rows.map((row) => ({
      ...mapUser(row),
      venues: normalizeVenueRows(row.venues),
    }));
  }

  async function findVenueIdsForUser(userId, db = pool) {
    const { rows } = await db.query(
      `SELECT venue_id FROM user_venues WHERE user_id = $1 ORDER BY venue_id`,
      [userId],
    );
    return rows.map((row) => row.venue_id);
  }

  async function findActiveVenueIds(venueIds, db = pool) {
    if (venueIds.length === 0) {
      return [];
    }

    const { rows } = await db.query(
      'SELECT id FROM venues WHERE id = ANY($1::uuid[]) AND is_active = true',
      [venueIds],
    );
    return rows.map((row) => row.id);
  }

  async function countOtherActiveAdmins(userId, db = pool) {
    const { rows } = await db.query(
      `SELECT count(*)::int AS count
       FROM users
       WHERE role = 'admin' AND is_active = true AND id <> $1`,
      [userId],
    );
    return rows[0].count;
  }

  async function acquireRoleMutationLock(db = pool) {
    await db.query('SELECT pg_advisory_xact_lock($1)', [ROLE_MUTATION_LOCK_KEY]);
  }

  async function createUser(
    { name, email, passwordHash, role, isActive = true, mustChangePassword = true },
    db = pool,
  ) {
    try {
      const { rows } = await db.query(
        `INSERT INTO users
           (name, email, password_hash, role, is_active, must_change_password)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING ${USER_COLUMNS}`,
        [name, email, passwordHash, role, isActive, mustChangePassword],
      );
      return mapUser(rows[0]);
    } catch (error) {
      if (error?.code === '23505' && error.constraint === 'users_email_key') {
        throw new EmailConflictError();
      }
      throw error;
    }
  }

  async function updateUser(userId, changes, db = pool) {
    const sets = [];
    const values = [];

    for (const [key, column] of Object.entries(USER_UPDATE_COLUMNS)) {
      if (Object.hasOwn(changes, key)) {
        values.push(changes[key]);
        sets.push(`${column} = $${values.length}`);
      }
    }

    if (sets.length === 0) {
      return findUserById(userId, db);
    }

    values.push(userId);
    const { rows } = await db.query(
      `UPDATE users
       SET ${sets.join(', ')}
       WHERE id = $${values.length}
       RETURNING ${USER_COLUMNS}`,
      values,
    );
    return mapUser(rows[0]);
  }

  async function setUserVenues(userId, venueIds, db = pool) {
    await db.query('DELETE FROM user_venues WHERE user_id = $1', [userId]);

    if (venueIds.length === 0) {
      return;
    }

    await db.query(
      `INSERT INTO user_venues (user_id, venue_id)
       SELECT $1, unnest($2::uuid[])`,
      [userId, venueIds],
    );
  }

  async function updatePassword(userId, passwordHash, db = pool) {
    const { rowCount } = await db.query(
      `UPDATE users
       SET password_hash = $2, must_change_password = true
       WHERE id = $1`,
      [userId, passwordHash],
    );
    return rowCount > 0;
  }

  async function bumpTokenVersion(userId, db = pool) {
    const { rows } = await db.query(
      `UPDATE users
       SET token_version = token_version + 1
       WHERE id = $1
       RETURNING token_version`,
      [userId],
    );
    return rows[0]?.token_version ?? null;
  }

  async function revokeAllUserRefreshTokens(userId, revokedAt, db = pool) {
    const { rows } = await db.query(
      `UPDATE refresh_tokens
       SET revoked_at = $2
       WHERE user_id = $1 AND revoked_at IS NULL
       RETURNING id`,
      [userId, revokedAt],
    );
    return rows.map((row) => row.id);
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
    findUserByEmail,
    findUserById,
    findUserForUpdate,
    findUserWithVenues,
    listUsers,
    findVenueIdsForUser,
    findActiveVenueIds,
    countOtherActiveAdmins,
    acquireRoleMutationLock,
    createUser,
    updateUser,
    setUserVenues,
    updatePassword,
    bumpTokenVersion,
    revokeAllUserRefreshTokens,
    insertAuditLog,
  };
}
