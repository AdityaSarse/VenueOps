import { describe, expect, it } from 'vitest';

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
