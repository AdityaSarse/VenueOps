import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { registerRouteDefinitions } from './config/routeDefinitions.js';
import * as password from './lib/password.js';
import * as tokens from './lib/tokens.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { requestLogger } from './middleware/requestLogger.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createAuthenticate } from './middleware/authenticate.js';
import { attachVenueScope } from './middleware/attachVenueScope.js';
import { authorize } from './middleware/authorize.js';
import { requirePasswordChanged } from './middleware/requirePasswordChanged.js';
import { createAuthRepository } from './modules/auth/auth.repository.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { createLoginRateLimiter } from './modules/auth/auth.rateLimit.js';
import { createAuthController } from './modules/auth/auth.controller.js';
import { createHealthService } from './modules/health/health.service.js';
import { createHealthController } from './modules/health/health.controller.js';
import { createUsersRepository } from './modules/users/users.repository.js';
import { createUsersService } from './modules/users/users.service.js';
import { createUsersController } from './modules/users/users.controller.js';
import { createVenuesRepository } from './modules/venues/venues.repository.js';
import { createVenuesService } from './modules/venues/venues.service.js';
import { createVenuesController } from './modules/venues/venues.controller.js';
import { createLocationsRepository } from './modules/locations/locations.repository.js';
import { createLocationsService } from './modules/locations/locations.service.js';
import { createLocationsController } from './modules/locations/locations.controller.js';
import { createTeamsRepository } from './modules/teams/teams.repository.js';
import { createTeamsService } from './modules/teams/teams.service.js';
import { createTeamsController } from './modules/teams/teams.controller.js';
import { createIncidentsRepository } from './modules/incidents/incidents.repository.js';
import { createIncidentsService } from './modules/incidents/incidents.service.js';
import { createIncidentsController } from './modules/incidents/incidents.controller.js';

export function createApp({ config, logger, pool, redis }) {
  const app = express();
  app.disable('x-powered-by');

  if (config.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
  }

  app.use(requestIdMiddleware);
  app.use(requestLogger(logger));
  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGIN, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  const healthService = createHealthService({ pool, redis, logger });
  const healthController = createHealthController(healthService);

  const authRepository = createAuthRepository({ pool });
  const rateLimiter = createLoginRateLimiter({ redis });
  const authService = createAuthService({
    config,
    repository: authRepository,
    rateLimiter,
    password,
    tokens,
  });
  const authController = createAuthController({ authService, config });
  const authenticate = createAuthenticate({
    repository: authRepository,
    tokens,
    secret: config.JWT_SECRET,
  });

  const teamsRepository = createTeamsRepository({ pool });
  const teamsService = createTeamsService({ repository: teamsRepository });
  const teamsController = createTeamsController({ teamsService });

  const incidentsRepository = createIncidentsRepository({ pool });
  const incidentsService = createIncidentsService({ repository: incidentsRepository });
  const incidentsController = createIncidentsController({ incidentsService });

  const usersRepository = createUsersRepository({ pool });
  const usersService = createUsersService({
    repository: usersRepository,
    password,
    onTeamMembershipCleanup: teamsService.cleanupUserTeamMemberships,
  });
  const usersController = createUsersController({ usersService });

  const venuesRepository = createVenuesRepository({ pool });
  const venuesService = createVenuesService({ repository: venuesRepository });
  const venuesController = createVenuesController({ venuesService });

  const locationsRepository = createLocationsRepository({ pool });
  const locationsService = createLocationsService({ repository: locationsRepository });
  const locationsController = createLocationsController({ locationsService });

  registerRouteDefinitions(app, {
    healthController,
    authController,
    usersController,
    venuesController,
    locationsController,
    teamsController,
    incidentsController,
    authenticate,
    authorize,
    requirePasswordChanged,
    attachVenueScope,
  });

  app.use(notFound);
  app.use(errorHandler(logger));

  return app;
}
