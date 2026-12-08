import Redis from 'ioredis';

const ERROR_LOG_INTERVAL_MS = 30000;
const MAX_RETRY_DELAY_MS = 2000;

function safeMessage(error) {
  const message = typeof error?.message === 'string' ? error.message : undefined;
  return message ? message.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[redacted-url]') : undefined;
}

export function buildRedisOptions() {
  return {
    maxRetriesPerRequest: 3,
    enableOfflineQueue: false,
    retryStrategy(times) {
      return Math.min(times * 200, MAX_RETRY_DELAY_MS);
    },
  };
}

export function createConnectionLogger(
  logger,
  { now = Date.now, throttleMs = ERROR_LOG_INTERVAL_MS } = {},
) {
  let down = false;
  let lastErrorLogAt = 0;

  function onError(error) {
    const current = now();
    if (!down || current - lastErrorLogAt >= throttleMs) {
      logger.error(
        { errorCode: error?.code, errorMessage: safeMessage(error) },
        'Redis connection error',
      );
      lastErrorLogAt = current;
      down = true;
    }
  }

  function onReady() {
    if (down) {
      logger.info('Redis connection restored');
      down = false;
    }
  }

  return { onError, onReady };
}

export function createRedis(config, logger) {
  const redis = new Redis(config.REDIS_URL, buildRedisOptions());
  const connectionLogger = createConnectionLogger(logger);

  redis.on('error', connectionLogger.onError);
  redis.on('ready', connectionLogger.onReady);

  return redis;
}
