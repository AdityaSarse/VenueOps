import { describe, expect, it, vi } from 'vitest';

import { PUBLIC, isKnownPermission } from '../src/config/permissions.js';
import {
  AUTH_BEARER,
  AUTH_NONE,
  registerRouteDefinitions,
  routeDefinitions,
  validateRouteDefinitions,
} from '../src/config/routeDefinitions.js';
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

  it('requires attachVenueScope for Bearer routes', () => {
    const base = routeDefinitions.find((definition) => definition.auth === AUTH_BEARER);
    const { app } = createRecordingApp();
    const dependencies = {
      ...createRouteDependencies(),
      attachVenueScope: undefined,
    };

    expect(() =>
      registerRouteDefinitions(app, dependencies, [{ ...base, handler: () => () => {} }]),
    ).toThrow(/attachVenueScope is missing/i);
  });

  it('orders bearer middleware before body validation and the handler', () => {
    const { app, registered } = createRecordingApp();
    const authenticate = vi.fn();
    const requirePasswordChanged = vi.fn();
    const authorizeMiddleware = vi.fn();
    const attachVenueScope = vi.fn();
    const bodyValidation = vi.fn();
    const handler = vi.fn();
    const definition = {
      method: 'get',
      path: '/test/venues/:venueId',
      auth: AUTH_BEARER,
      permission: 'incidents:view',
      venueScoped: true,
      middleware: [bodyValidation],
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
      attachVenueScope,
      bodyValidation,
      handler,
    ]);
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
