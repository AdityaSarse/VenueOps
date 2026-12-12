import { ROLES } from '../config/permissions.js';

const SAFE_COLUMN = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/;

function normalizeVenueIds(venueIds) {
  if (!Array.isArray(venueIds)) {
    throw new TypeError('Venue IDs must be an array.');
  }

  const unique = new Set();

  for (const venueId of venueIds) {
    if (typeof venueId !== 'string' || venueId.length === 0) {
      throw new TypeError('Each venue ID must be a non-empty string.');
    }
    unique.add(venueId);
  }

  return Object.freeze([...unique].sort());
}

export function createVenueScope({ role, venueIds = [] } = {}) {
  if (!ROLES.includes(role)) {
    throw new TypeError(`Unknown role "${role}".`);
  }

  const isGlobal = role === 'admin';
  const normalizedVenueIds = normalizeVenueIds(venueIds);

  return Object.freeze({
    isGlobal,
    venueIds: isGlobal ? Object.freeze([]) : normalizedVenueIds,
  });
}

export function assertVenueScope(scope) {
  if (!scope || typeof scope !== 'object') {
    throw new TypeError('A venue scope is required.');
  }

  if (typeof scope.isGlobal !== 'boolean') {
    throw new TypeError('Venue scope isGlobal must be a boolean.');
  }

  if (!Array.isArray(scope.venueIds)) {
    throw new TypeError('Venue scope venueIds must be an array.');
  }

  for (const venueId of scope.venueIds) {
    if (typeof venueId !== 'string' || venueId.length === 0) {
      throw new TypeError('Venue scope venueIds must contain non-empty strings.');
    }
  }

  return scope;
}

export function scopeIncludesVenue(scope, venueId) {
  assertVenueScope(scope);
  return scope.isGlobal || scope.venueIds.includes(venueId);
}

export function venueScopeClause(scope, { column = 'venue_id', values = [] } = {}) {
  assertVenueScope(scope);

  if (typeof column !== 'string' || !SAFE_COLUMN.test(column)) {
    throw new TypeError('Venue scope column must be a safe SQL identifier.');
  }

  if (!Array.isArray(values)) {
    throw new TypeError('Venue scope values must be an array.');
  }

  const params = [...values];

  if (scope.isGlobal) {
    return { sql: 'TRUE', values: params };
  }

  if (scope.venueIds.length === 0) {
    return { sql: 'FALSE', values: params };
  }

  params.push(scope.venueIds);
  return {
    sql: `${column} = ANY($${params.length}::uuid[])`,
    values: params,
  };
}
