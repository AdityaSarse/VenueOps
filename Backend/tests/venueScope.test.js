import { describe, expect, it } from 'vitest';

import {
  assertVenueScope,
  createVenueScope,
  scopeIncludesVenue,
  venueScopeClause,
} from '../src/lib/venueScope.js';
import { attachVenueScope } from '../src/middleware/attachVenueScope.js';

function runAttach(req) {
  let error;

  attachVenueScope(req, {}, (nextError) => {
    error = nextError;
  });

  return { req, error };
}

describe('createVenueScope', () => {
  it('makes admin global and freezes the scope', () => {
    const scope = createVenueScope({
      role: 'admin',
      venueIds: ['venue-b', 'venue-a'],
    });

    expect(scope).toEqual({ isGlobal: true, venueIds: [] });
    expect(Object.isFrozen(scope)).toBe(true);
    expect(Object.isFrozen(scope.venueIds)).toBe(true);
  });

  it('deduplicates and sorts venue IDs for non-admin roles', () => {
    const scope = createVenueScope({
      role: 'manager',
      venueIds: ['venue-b', 'venue-a', 'venue-b'],
    });

    expect(scope).toEqual({
      isGlobal: false,
      venueIds: ['venue-a', 'venue-b'],
    });
    expect(Object.isFrozen(scope)).toBe(true);
    expect(Object.isFrozen(scope.venueIds)).toBe(true);
  });

  it('rejects unknown roles and invalid venue IDs', () => {
    expect(() => createVenueScope({ role: 'owner', venueIds: [] })).toThrow(
      /unknown role/i,
    );
    expect(() => createVenueScope({ role: 'manager', venueIds: 'venue-a' })).toThrow(
      /must be an array/i,
    );
    expect(() =>
      createVenueScope({ role: 'manager', venueIds: ['venue-a', ''] }),
    ).toThrow(/non-empty string/i);
  });
});

describe('assertVenueScope', () => {
  it('accepts a valid scope and rejects malformed scopes', () => {
    const scope = createVenueScope({ role: 'manager', venueIds: ['venue-a'] });

    expect(assertVenueScope(scope)).toBe(scope);
    expect(() => assertVenueScope(null)).toThrow(/scope is required/i);
    expect(() => assertVenueScope({ isGlobal: 'yes', venueIds: [] })).toThrow(
      /isGlobal must be a boolean/i,
    );
    expect(() => assertVenueScope({ isGlobal: false, venueIds: 'venue-a' })).toThrow(
      /venueIds must be an array/i,
    );
  });
});

describe('scopeIncludesVenue', () => {
  it('allows every venue for admin and only memberships for others', () => {
    const admin = createVenueScope({ role: 'admin', venueIds: [] });
    const manager = createVenueScope({
      role: 'manager',
      venueIds: ['venue-a'],
    });

    expect(scopeIncludesVenue(admin, 'venue-b')).toBe(true);
    expect(scopeIncludesVenue(manager, 'venue-a')).toBe(true);
    expect(scopeIncludesVenue(manager, 'venue-b')).toBe(false);
  });
});

describe('venueScopeClause', () => {
  it('returns TRUE for an admin scope without changing existing values', () => {
    const admin = createVenueScope({ role: 'admin', venueIds: [] });

    expect(
      venueScopeClause(admin, { column: 'v.id', values: ['existing'] }),
    ).toEqual({
      sql: 'TRUE',
      values: ['existing'],
    });
  });

  it('returns FALSE for an empty non-admin scope without changing values', () => {
    const manager = createVenueScope({ role: 'manager', venueIds: [] });

    expect(
      venueScopeClause(manager, { values: ['existing', 42] }),
    ).toEqual({
      sql: 'FALSE',
      values: ['existing', 42],
    });
  });

  it('numbers the venue placeholder after existing values', () => {
    const manager = createVenueScope({
      role: 'manager',
      venueIds: ['venue-a', 'venue-b'],
    });

    expect(
      venueScopeClause(manager, {
        column: 'v.id',
        values: ['incident-1', 42],
      }),
    ).toEqual({
      sql: 'v.id = ANY($3::uuid[])',
      values: ['incident-1', 42, ['venue-a', 'venue-b']],
    });
  });

  it('rejects unsafe SQL identifiers', () => {
    const manager = createVenueScope({ role: 'manager', venueIds: ['venue-a'] });

    expect(() =>
      venueScopeClause(manager, { column: 'v.id; DROP TABLE venues' }),
    ).toThrow(/safe SQL identifier/i);
  });
});

describe('attachVenueScope', () => {
  it('attaches a manager scope from fresh venue IDs', () => {
    const { req, error } = runAttach({
      user: { role: 'manager' },
      venueIds: ['venue-b', 'venue-a'],
    });

    expect(error).toBeUndefined();
    expect(req.venueScope).toEqual({
      isGlobal: false,
      venueIds: ['venue-a', 'venue-b'],
    });
  });

  it('attaches a global scope for an admin', () => {
    const { req, error } = runAttach({
      user: { role: 'admin' },
      venueIds: ['venue-a'],
    });

    expect(error).toBeUndefined();
    expect(req.venueScope).toEqual({ isGlobal: true, venueIds: [] });
  });

  it('fails closed to an empty scope when membership is missing', () => {
    const { req, error } = runAttach({ user: { role: 'responder' } });

    expect(error).toBeUndefined();
    expect(req.venueScope).toEqual({ isGlobal: false, venueIds: [] });
  });

  it('requires an authenticated user', () => {
    const { error } = runAttach({});

    expect(error).toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
  });
});
