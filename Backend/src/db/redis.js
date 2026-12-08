import Redis from 'ioredis';

export function createRedis(config, logger) {
  const redis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: 3,
    retryStrategy(times) {
      return Math.min(times * 200, 2000);
    },
  });

  redis.on('error', (error) => {
    logger.error(
      { err: { name: error?.name, code: error?.code, message: error?.message } },
      'Redis client error',
    );
  });

  return redis;
}
