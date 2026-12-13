import express from 'express';

import { registerRouteDefinitions } from '../../src/config/routeDefinitions.js';
import { AppError } from '../../src/lib/errors.js';
import { attachVenueScope } from '../../src/middleware/attachVenueScope.js';
import { authorize } from '../../src/middleware/authorize.js';
import { errorHandler } from '../../src/middleware/errorHandler.js';
import { notFound } from '../../src/middleware/notFound.js';
import { requestIdMiddleware } from '../../src/middleware/requestId.js';
import { requirePasswordChanged } from '../../src/middleware/requirePasswordChanged.js';
import { createUsersController } from '../../src/modules/users/users.controller.js';
import { usersRouteDefinitions } from '../../src/modules/users/users.routes.js';

export const TEST_ADMIN_ID = '00000000-0000-4000-8000-000000000001';

function testAuthenticate(req, res, next) {
  const userId = req.get('x-test-user-id') ?? TEST_ADMIN_ID;
  const role = req.get('x-test-role') ?? 'admin';

  if (!userId) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required.'));
    return;
  }

  req.user = {
    id: userId,
    name: 'Test User',
    email: 'test@example.com',
    role,
    isActive: true,
    mustChangePassword: false,
    tokenVersion: 0,
  };
  req.venueIds = [];
  next();
}

export function createUsersTestApp({ usersService } = {}) {
  if (!usersService) {
    throw new TypeError('A users service is required.');
  }

  const usersController = createUsersController({ usersService });

  const app = express();
  app.use(requestIdMiddleware);
  app.use(express.json());
  registerRouteDefinitions(
    app,
    {
      authenticate: testAuthenticate,
      requirePasswordChanged,
      authorize,
      attachVenueScope,
      usersController,
    },
    usersRouteDefinitions,
  );
  app.use(notFound);
  app.use(errorHandler({ error() {} }));

  return { app, usersController };
}
