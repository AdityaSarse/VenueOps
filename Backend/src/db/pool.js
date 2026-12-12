import { Pool } from 'pg';

export function createPool(config, logger) {
  const pool = new Pool({
    connectionString: config.APP_DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });

  pool.on('error', (error) => {
    logger.error(
      { err: { name: error?.name, code: error?.code, message: error?.message } },
      'Postgres pool error',
    );
  });

  return pool;
}
