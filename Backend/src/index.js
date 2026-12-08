import { loadConfig } from './config/env.js';
import { createLogger } from './lib/logger.js';
import { createPool } from './db/pool.js';
import { createRedis } from './db/redis.js';
import { createApp } from './app.js';

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const logger = createLogger({ level: config.LOG_LEVEL });
const pool = createPool(config, logger);
const redis = createRedis(config, logger);
const app = createApp({ config, logger, pool, redis });

const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'Server listening');
});

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');

  const forceTimer = setTimeout(() => {
    logger.error({ signal }, 'Forced shutdown after timeout');
    process.exit(1);
  }, 10000);
  forceTimer.unref();

  server.close(async (closeError) => {
    clearTimeout(forceTimer);

    try {
      await pool.end();
      await redis.quit();
    } catch (error) {
      logger.error(
        { err: { name: error?.name, message: error?.message } },
        'Error closing resources',
      );
    }

    if (closeError) {
      logger.error(
        { err: { name: closeError.name, message: closeError.message } },
        'Error closing server',
      );
      process.exit(1);
    }

    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  logger.error(
    {
      err: {
        name: 'UnhandledRejection',
        message: reason instanceof Error ? reason.message : String(reason),
      },
    },
    'Unhandled rejection',
  );
  process.exit(1);
});

process.on('uncaughtException', (error) => {
  logger.error({ err: { name: error.name, message: error.message } }, 'Uncaught exception');
  process.exit(1);
});
