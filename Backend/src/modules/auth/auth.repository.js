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

const REFRESH_TOKEN_COLUMNS = `
  id,
  user_id,
  token_hash,
  family_id,
  expires_at,
  revoked_at,
  replaced_by,
  ip,
  user_agent,
  created_at
`;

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

function mapRefreshToken(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    familyId: row.family_id,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    replacedBy: row.replaced_by,
    ip: row.ip,
    userAgent: row.user_agent,
    createdAt: row.created_at,
  };
}

function mapVenue(row) {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    timezone: row.timezone,
    isActive: row.is_active,
  };
}

function nullIfBlank(value) {
  return value === undefined || value === null || value === '' ? null : value;
}

export function createAuthRepository({ pool }) {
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

  async function findUserWithVenueIds(userId, db = pool) {
    const { rows } = await db.query(
      `SELECT ${USER_COLUMNS},
         COALESCE(
           (
             SELECT array_agg(uv.venue_id ORDER BY uv.venue_id)
             FROM user_venues uv
             JOIN venues v ON v.id = uv.venue_id AND v.is_active = true
             WHERE uv.user_id = users.id
           ),
           ARRAY[]::uuid[]
         ) AS venue_ids
       FROM users
       WHERE users.id = $1
       LIMIT 1`,
      [userId],
    );

    const user = mapUser(rows[0]);
    if (!user) {
      return null;
    }

    return { ...user, venueIds: rows[0].venue_ids ?? [] };
  }

  async function findUserForUpdate(userId, db = pool) {
    const { rows } = await db.query(
      `SELECT ${USER_COLUMNS} FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    return mapUser(rows[0]);
  }

  async function findUserWithVenues(userId, db = pool) {
    const user = await findUserById(userId, db);
    if (!user) {
      return null;
    }

    const { rows } = await db.query(
      `SELECT v.id, v.name, v.address, v.timezone, v.is_active
       FROM venues v
       JOIN user_venues uv ON uv.venue_id = v.id
       WHERE uv.user_id = $1 AND v.is_active = true
       ORDER BY v.name`,
      [userId],
    );

    return { ...user, venues: rows.map(mapVenue) };
  }

  async function updateLastLogin(userId, at, db = pool) {
    const { rowCount } = await db.query(
      'UPDATE users SET last_login_at = $2 WHERE id = $1',
      [userId, at],
    );
    return rowCount > 0;
  }

  async function insertRefreshToken(
    { userId, tokenHash, familyId, expiresAt, ip, userAgent },
    db = pool,
  ) {
    const { rows } = await db.query(
      `INSERT INTO refresh_tokens
         (user_id, token_hash, family_id, expires_at, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        userId,
        tokenHash,
        familyId,
        expiresAt,
        nullIfBlank(ip),
        nullIfBlank(userAgent),
      ],
    );
    return rows[0]?.id ?? null;
  }

  async function findRefreshTokenForUpdate(tokenHash, db = pool) {
    const { rows } = await db.query(
      `SELECT ${REFRESH_TOKEN_COLUMNS}
       FROM refresh_tokens
       WHERE token_hash = $1
       FOR UPDATE`,
      [tokenHash],
    );
    return mapRefreshToken(rows[0]);
  }

  async function markRefreshTokenReplaced(tokenId, replacedById, revokedAt, db = pool) {
    const { rowCount } = await db.query(
      `UPDATE refresh_tokens
       SET replaced_by = $2, revoked_at = $3
       WHERE id = $1 AND revoked_at IS NULL`,
      [tokenId, replacedById, revokedAt],
    );
    return rowCount > 0;
  }

  async function revokeRefreshToken(tokenId, revokedAt, db = pool) {
    const { rowCount } = await db.query(
      `UPDATE refresh_tokens
       SET revoked_at = $2
       WHERE id = $1 AND revoked_at IS NULL`,
      [tokenId, revokedAt],
    );
    return rowCount > 0;
  }

  async function revokeFamily(familyId, revokedAt, db = pool) {
    const { rows } = await db.query(
      `UPDATE refresh_tokens
       SET revoked_at = $2
       WHERE family_id = $1 AND revoked_at IS NULL
       RETURNING id`,
      [familyId, revokedAt],
    );
    return rows.map((row) => row.id);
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

  async function updatePassword(userId, passwordHash, db = pool) {
    const { rowCount } = await db.query(
      `UPDATE users
       SET password_hash = $2, must_change_password = false
       WHERE id = $1`,
      [userId, passwordHash],
    );
    return rowCount > 0;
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
    findUserWithVenueIds,
    findUserForUpdate,
    findUserWithVenues,
    updateLastLogin,
    insertRefreshToken,
    findRefreshTokenForUpdate,
    markRefreshTokenReplaced,
    revokeRefreshToken,
    revokeFamily,
    revokeAllUserRefreshTokens,
    bumpTokenVersion,
    updatePassword,
    insertAuditLog,
  };
}
