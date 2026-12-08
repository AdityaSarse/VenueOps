import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { requestIdMiddleware } from './middleware/requestId.js';
import { requestLogger } from './middleware/requestLogger.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createHealthService } from './modules/health/health.service.js';
import { createHealthController } from './modules/health/health.controller.js';
import { createHealthRouter } from './modules/health/health.routes.js';

export function createApp({ config, logger, pool, redis }) {
  const app = express();
  app.disable('x-powered-by');

  app.use(requestIdMiddleware);
  app.use(requestLogger(logger));
  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGIN, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  const healthService = createHealthService({ pool, redis, logger });
  const healthController = createHealthController(healthService);
  app.use('/health', createHealthRouter(healthController));

  app.use(notFound);
  app.use(errorHandler(logger));

  return app;
}
