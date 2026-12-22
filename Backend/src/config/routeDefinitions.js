import { authRouteDefinitions } from '../modules/auth/auth.routes.js';
import {
  createHealthHandler,
  healthRouteDefinition,
} from '../modules/health/health.routes.js';
import { incidentsRouteDefinitions } from '../modules/incidents/incidents.routes.js';
import { locationsRouteDefinitions } from '../modules/locations/locations.routes.js';
import { teamsRouteDefinitions } from '../modules/teams/teams.routes.js';
import { usersRouteDefinitions } from '../modules/users/users.routes.js';
import { venuesRouteDefinitions } from '../modules/venues/venues.routes.js';
import { validateBody } from '../middleware/validateBody.js';
import { validateParams } from '../middleware/validateParams.js';
import { validateQuery } from '../middleware/validateQuery.js';
import { isKnownPermission, PUBLIC } from './permissions.js';

export const AUTH_NONE = 'none';
export const AUTH_BEARER = 'bearer';

const AUTH_MODES = new Set([AUTH_NONE, AUTH_BEARER]);
const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);

export const routeDefinitions = Object.freeze([
  { ...healthRouteDefinition, handler: createHealthHandler },
  ...authRouteDefinitions,
  ...usersRouteDefinitions,
  ...venuesRouteDefinitions,
  ...locationsRouteDefinitions,
  ...teamsRouteDefinitions,
  ...incidentsRouteDefinitions,
]);

function routeLabel(definition) {
  const method = String(definition?.method ?? '(missing method)').toUpperCase();
  const path = definition?.path ?? '(missing path)';
  return `${method} ${path}`;
}

export function noStore(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  next();
}

function validateSchema(definition, field, label) {
  const schema = definition[field];
  if (schema === undefined) {
    return;
  }

  if (!schema || typeof schema.safeParse !== 'function') {
    throw new Error(`Route ${label} has an invalid ${field}.`);
  }
}

export function validateRouteDefinitions(definitions = routeDefinitions) {
  if (!Array.isArray(definitions)) {
    throw new Error('Route definitions must be an array.');
  }

  const seen = new Set();

  for (const definition of definitions) {
    if (!definition || typeof definition !== 'object') {
      throw new Error('Each route definition must be an object.');
    }

    const label = routeLabel(definition);

    if (typeof definition.method !== 'string' || !HTTP_METHODS.has(definition.method.toLowerCase())) {
      throw new Error(`Route ${label} has an unsupported HTTP method.`);
    }

    if (typeof definition.path !== 'string' || !definition.path.startsWith('/')) {
      throw new Error(`Route ${label} must have an absolute path.`);
    }

    if (!definition.auth) {
      throw new Error(`Route ${label} is missing auth.`);
    }

    if (!AUTH_MODES.has(definition.auth)) {
      throw new Error(`Route ${label} has an unknown auth mode "${definition.auth}".`);
    }

    if (!definition.permission) {
      throw new Error(`Route ${label} is missing a permission.`);
    }

    if (!isKnownPermission(definition.permission)) {
      throw new Error(`Route ${label} declares unknown permission "${definition.permission}".`);
    }

    if (definition.auth === AUTH_BEARER && definition.permission === PUBLIC) {
      throw new Error(`Route ${label} is Bearer-authenticated but declares PUBLIC.`);
    }

    if (
      definition.venueScoped !== undefined &&
      typeof definition.venueScoped !== 'boolean'
    ) {
      throw new Error(`Route ${label} has a non-boolean venueScoped flag.`);
    }

    if (definition.venueScoped && definition.auth !== AUTH_BEARER) {
      throw new Error(`Route ${label} declares venueScoped without Bearer auth.`);
    }

    if (definition.path.includes(':venueId') && definition.venueScoped !== true) {
      throw new Error(`Route ${label} contains :venueId but is not venueScoped.`);
    }

    validateSchema(definition, 'paramsSchema', label);
    validateSchema(definition, 'querySchema', label);
    validateSchema(definition, 'bodySchema', label);

    if (typeof definition.handler !== 'function') {
      throw new Error(`Route ${label} is missing a handler.`);
    }

    const key = `${definition.method.toLowerCase()} ${definition.path}`;
    if (seen.has(key)) {
      throw new Error(`Duplicate route definition for ${label}.`);
    }
    seen.add(key);
  }

  return definitions;
}

export function registerRouteDefinitions(
  app,
  dependencies,
  definitions = routeDefinitions,
) {
  validateRouteDefinitions(definitions);

  for (const definition of definitions) {
    const middleware = [];

    if (definition.noStore) {
      middleware.push(noStore);
    }

    if (definition.auth === AUTH_BEARER) {
      middleware.push(dependencies.authenticate);

      if (!definition.passwordChangeExempt) {
        middleware.push(dependencies.requirePasswordChanged);
      }

      middleware.push(dependencies.authorize(definition.permission));

      if (definition.venueScoped === true) {
        if (typeof dependencies.attachVenueScope !== 'function') {
          throw new Error(
            `Route ${routeLabel(definition)} is venue-scoped but attachVenueScope is missing.`,
          );
        }

        middleware.push(dependencies.attachVenueScope);
      }
    }

    if (definition.paramsSchema) {
      middleware.push(validateParams(definition.paramsSchema));
    }

    if (definition.querySchema) {
      middleware.push(validateQuery(definition.querySchema));
    }

    if (definition.bodySchema) {
      middleware.push(validateBody(definition.bodySchema));
    }

    middleware.push(definition.handler(dependencies));
    app[definition.method](definition.path, ...middleware);
  }

  return app;
}
