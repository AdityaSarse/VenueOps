const DEFAULT_TIMEOUT_MS = 2000;

function safeMessage(error) {
  const message = typeof error?.message === 'string' ? error.message : undefined;
  return message ? message.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[redacted-url]') : undefined;
}

function withTimeout(run, timeoutMs) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Health check timed out');
      error.code = 'ETIMEDOUT';
      reject(error);
    }, timeoutMs);
  });

  return Promise.race([run(), timeout]).finally(() => {
    clearTimeout(timer);
  });
}

export function createHealthService({ pool, redis, logger }) {
  async function checkDependency(name, requestId, run) {
    try {
      await withTimeout(run, DEFAULT_TIMEOUT_MS);
      return { name, status: 'up' };
    } catch (error) {
      logger.warn(
        {
          requestId,
          dependency: name,
          errorCode: error?.code,
          errorMessage: safeMessage(error),
        },
        'Health check failed',
      );
      return { name, status: 'down' };
    }
  }

  return {
    async check(requestId) {
      const results = await Promise.all([
        checkDependency('postgres', requestId, () => pool.query('SELECT 1')),
        checkDependency('redis', requestId, () => redis.ping()),
      ]);

      const dependencies = {};
      for (const result of results) {
        dependencies[result.name] = result.status;
      }

      const allUp = results.every((result) => result.status === 'up');
      return { status: allUp ? 'ok' : 'degraded', dependencies };
    },
  };
}
