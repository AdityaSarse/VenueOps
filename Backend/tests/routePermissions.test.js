import { describe, expect, it, vi } from 'vitest';

import { PUBLIC, isKnownPermission } from '../src/config/permissions.js';
import {
  AUTH_BEARER,
  AUTH_NONE,
  registerRouteDefinitions,
  routeDefinitions,
  validateRouteDefinitions,
} from '../src/config/routeDefinitions.js';
import {
  listUsersQuery,
  updateUserBody,
  userIdParams,
} from '../src/modules/users/users.schemas.js';
import { createRouteDependencies } from './helpers/authTestApp.js';

function createRecordingApp() {
  const registered = [];
  const app = {};

  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    app[method] = (path, ...handlers) => {
      registered.push({ method, path, handlers });
    };
  }

  return { app, registered };
}

function findRoute(method, path) {
  return routeDefinitions.find(
    (definition) => definition.method === method && definition.path === path,
  );
}

describe('route definitions', () => {
  it('passes validation with auth and a known permission on every route', () => {
    expect(() => validateRouteDefinitions()).not.toThrow();

    for (const definition of routeDefinitions) {
      expect([AUTH_NONE, AUTH_BEARER]).toContain(definition.auth);
      expect(isKnownPermission(definition.permission)).toBe(true);
      expect(typeof definition.handler).toBe('function');
    }
  });

  it('declares /health as unauthenticated and public', () => {
    const health = findRoute('get', '/health');

    expect(health).toMatchObject({
      auth: AUTH_NONE,
      permission: PUBLIC,
    });
  });

  it('declares the auth endpoints', () => {
    const expected = [
      ['post', '/auth/login', AUTH_NONE, PUBLIC],
      ['post', '/auth/refresh', AUTH_NONE, PUBLIC],
      ['post', '/auth/logout', AUTH_NONE, PUBLIC],
      ['get', '/auth/me', AUTH_BEARER, 'auth:self'],
      ['post', '/auth/change-password', AUTH_BEARER, 'auth:self'],
    ];

    for (const [method, path, auth, permission] of expected) {
      expect(findRoute(method, path)).toMatchObject({ auth, permission });
    }
  });

  it('declares the admin user endpoints without venue scoping', () => {
    const expected = [
      ['post', '/users'],
      ['get', '/users'],
      ['get', '/users/:id'],
      ['patch', '/users/:id'],
      ['post', '/users/:id/reset-password'],
    ];

    for (const [method, path] of expected) {
      expect(findRoute(method, path)).toMatchObject({
        auth: AUTH_BEARER,
        permission: 'users:manage',
        noStore: true,
      });
      expect(findRoute(method, path).venueScoped).toBeUndefined();
      expect(findRoute(method, path).path).not.toContain(':venueId');
    }
  });

  it('declares the venue endpoints with the required permissions and scope flags', () => {
    const expected = [
      ['post', '/venues', 'venues:manage', false],
      ['get', '/venues', 'venues:view', true],
      ['get', '/venues/:venueId', 'venues:view', true],
      ['patch', '/venues/:venueId', 'venues:manage', true],
    ];

    for (const [method, path, permission, venueScoped] of expected) {
      const definition = findRoute(method, path);

      expect(definition).toMatchObject({
        auth: AUTH_BEARER,
        permission,
        noStore: true,
      });

      if (venueScoped) {
        expect(definition.venueScoped).toBe(true);
      } else {
        expect(definition.venueScoped).toBeUndefined();
      }
    }
  });

  it('declares the location endpoints as venue-scoped with the required permissions', () => {
    const expected = [
      ['post', '/venues/:venueId/locations', 'venues:manage'],
      ['get', '/venues/:venueId/locations', 'venues:view'],
      ['get', '/venues/:venueId/locations/:locationId', 'venues:view'],
      ['patch', '/venues/:venueId/locations/:locationId', 'venues:manage'],
    ];

    for (const [method, path, permission] of expected) {
      expect(findRoute(method, path)).toMatchObject({
        auth: AUTH_BEARER,
        permission,
        noStore: true,
        venueScoped: true,
      });
    }
  });

  it('declares the team endpoints as venue-scoped with the required permissions', () => {
    const expected = [
      ['post', '/venues/:venueId/teams', 'venues:manage'],
      ['get', '/venues/:venueId/teams', 'venues:view'],
      ['get', '/venues/:venueId/teams/:teamId', 'venues:view'],
      ['patch', '/venues/:venueId/teams/:teamId', 'venues:manage'],
      ['post', '/venues/:venueId/teams/:teamId/members', 'venues:manage'],
      [
        'patch',
        '/venues/:venueId/teams/:teamId/members/:userId',
        'venues:manage',
      ],
      [
        'delete',
        '/venues/:venueId/teams/:teamId/members/:userId',
        'venues:manage',
      ],
    ];

    for (const [method, path, permission] of expected) {
      expect(findRoute(method, path)).toMatchObject({
        auth: AUTH_BEARER,
        permission,
        noStore: true,
        venueScoped: true,
      });
    }

    expect(findRoute('delete', '/venues/:venueId/teams/:teamId')).toBeUndefined();
  });

  it('rejects routes that are missing auth or permission', () => {
    const base = routeDefinitions[0];

    expect(() => validateRouteDefinitions([{ ...base, auth: undefined }])).toThrow(
      /missing auth/i,
    );
    expect(() => validateRouteDefinitions([{ ...base, permission: undefined }])).toThrow(
      /missing a permission/i,
    );
  });

  it('rejects unknown permissions', () => {
    const base = routeDefinitions[0];

    expect(() =>
      validateRouteDefinitions([{ ...base, permission: 'users:delete' }]),
    ).toThrow(/unknown permission/i);
  });

  it('rejects invalid validation schemas', () => {
    const base = findRoute('get', '/users/:id');

    expect(() =>
      validateRouteDefinitions([{ ...base, paramsSchema: {} }]),
    ).toThrow(/invalid paramsSchema/i);
    expect(() =>
      validateRouteDefinitions([{ ...base, querySchema: {} }]),
    ).toThrow(/invalid querySchema/i);
    expect(() =>
      validateRouteDefinitions([{ ...base, bodySchema: {} }]),
    ).toThrow(/invalid bodySchema/i);
  });

  it('rejects a Bearer route declared PUBLIC', () => {
    const health = findRoute('get', '/health');

    expect(() => validateRouteDefinitions([{ ...health, auth: AUTH_BEARER }])).toThrow(
      /Bearer-authenticated but declares PUBLIC/,
    );
  });

  it('rejects duplicate method and path pairs', () => {
    expect(() =>
      validateRouteDefinitions([...routeDefinitions, routeDefinitions[0]]),
    ).toThrow(/Duplicate route definition/i);
  });

  it('requires :venueId routes to declare venueScoped', () => {
    const bearer = routeDefinitions.find((definition) => definition.auth === AUTH_BEARER);

    expect(() =>
      validateRouteDefinitions([{ ...bearer, path: '/venues/:venueId' }]),
    ).toThrow(/contains :venueId but is not venueScoped/i);

    expect(() =>
      validateRouteDefinitions([
        { ...bearer, path: '/venues/:venueId', venueScoped: false },
      ]),
    ).toThrow(/contains :venueId but is not venueScoped/i);
  });

  it('rejects venueScoped on a non-Bearer route', () => {
    const health = findRoute('get', '/health');

    expect(() =>
      validateRouteDefinitions([{ ...health, venueScoped: true }]),
    ).toThrow(/venueScoped without Bearer auth/i);
  });

  it('requires attachVenueScope for venue-scoped Bearer routes', () => {
    const base = routeDefinitions.find((definition) => definition.auth === AUTH_BEARER);
    const { app } = createRecordingApp();
    const dependencies = {
      ...createRouteDependencies(),
      attachVenueScope: undefined,
    };
    const definition = {
      ...base,
      method: 'get',
      path: '/venues/:venueId',
      venueScoped: true,
      handler: () => () => {},
    };

    expect(() =>
      registerRouteDefinitions(app, dependencies, [definition]),
    ).toThrow(/attachVenueScope is missing/i);
  });

  it('does not require attachVenueScope for non-venue-scoped Bearer routes', () => {
    const { app } = createRecordingApp();
    const definition = {
      method: 'get',
      path: '/users',
      auth: AUTH_BEARER,
      permission: 'users:manage',
      handler: () => () => {},
    };
    const dependencies = {
      ...createRouteDependencies(),
      attachVenueScope: undefined,
    };

    expect(() =>
      registerRouteDefinitions(app, dependencies, [definition]),
    ).not.toThrow();
  });

  it('skips attachVenueScope for non-venue-scoped Bearer routes', () => {
    const { app, registered } = createRecordingApp();
    const authenticate = vi.fn();
    const requirePasswordChanged = vi.fn();
    const authorizeMiddleware = vi.fn();
    const attachVenueScope = vi.fn();
    const handler = vi.fn();
    const definition = {
      method: 'get',
      path: '/users',
      auth: AUTH_BEARER,
      permission: 'users:manage',
      handler: () => handler,
    };

    registerRouteDefinitions(
      app,
      {
        authenticate,
        requirePasswordChanged,
        authorize: vi.fn(() => authorizeMiddleware),
        attachVenueScope,
      },
      [definition],
    );

    expect(registered[0].handlers).toEqual([
      authenticate,
      requirePasswordChanged,
      authorizeMiddleware,
      handler,
    ]);
    expect(registered[0].handlers).not.toContain(attachVenueScope);
  });

  it('orders Bearer middleware before params, query and body validation and the handler', () => {
    const { app, registered } = createRecordingApp();
    const authenticate = vi.fn();
    const requirePasswordChanged = vi.fn();
    const authorizeMiddleware = vi.fn();
    const attachVenueScope = vi.fn();
    const handler = vi.fn();
    const definition = {
      method: 'post',
      path: '/test/venues/:venueId',
      auth: AUTH_BEARER,
      permission: 'incidents:view',
      venueScoped: true,
      paramsSchema: userIdParams,
      querySchema: listUsersQuery,
      bodySchema: updateUserBody,
      handler: () => handler,
    };

    registerRouteDefinitions(
      app,
      {
        authenticate,
        requirePasswordChanged,
        authorize: vi.fn(() => authorizeMiddleware),
        attachVenueScope,
      },
      [definition],
    );

    expect(registered[0].handlers).toHaveLength(8);
    expect(registered[0].handlers[0]).toBe(authenticate);
    expect(registered[0].handlers[1]).toBe(requirePasswordChanged);
    expect(registered[0].handlers[2]).toBe(authorizeMiddleware);
    expect(registered[0].handlers[3]).toBe(attachVenueScope);
    expect(registered[0].handlers[4].name).toBe('validateParams');
    expect(registered[0].handlers[5].name).toBe('validateQuery');
    expect(registered[0].handlers[6].name).toBe('validateBody');
    expect(registered[0].handlers[7]).toBe(handler);
  });

  it('does not include the test-only venue route in production definitions', () => {
    expect(routeDefinitions.some((definition) => definition.path.startsWith('/test'))).toBe(
      false,
    );
  });

  it('mounts the same combined list that app.js registers', () => {
    const { app, registered } = createRecordingApp();

    registerRouteDefinitions(app, createRouteDependencies());

    expect(
      registered.map(({ method, path }) => ({ method, path })),
    ).toEqual(
      routeDefinitions.map(({ method, path }) => ({ method, path })),
    );
  });
});
