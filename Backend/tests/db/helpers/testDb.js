import { fileURLToPath } from 'node:url';

import { runner } from 'node-pg-migrate';
import pg from 'pg';

const { Client } = pg;

const migrationsDir = fileURLToPath(new URL('../../../migrations', import.meta.url));

const silentLogger = {
  info() {},
  warn() {},
  error: (...args) => console.error(...args),
  debug() {},
};

export async function bootstrapTestDatabase() {
  const url = getTestDatabaseUrl();
  const dbName = getTestDatabaseName(url);
  const maintenanceUrl = new URL(url.toString());
  maintenanceUrl.pathname = '/postgres';

  const client = new Client({ connectionString: maintenanceUrl.toString() });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(dbName)} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${quoteIdent(dbName)}`);
  } finally {
    await client.end();
  }

  return { databaseUrl: url.toString(), dbName };
}

export async function migrate(direction, databaseUrl = getTestDatabaseUrl().toString()) {
  await runner({
    databaseUrl,
    dir: migrationsDir,
    direction,
    count: Number.POSITIVE_INFINITY,
    migrationsTable: 'pgmigrations',
    logger: silentLogger,
  });
}

export async function withTestClient(databaseUrl, fn) {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function withAppClient(fn) {
  const appUrl = process.env.TEST_APP_DATABASE_URL;
  if (!appUrl) {
    throw new Error('TEST_APP_DATABASE_URL is not set');
  }

  const client = new Client({ connectionString: appUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

function getTestDatabaseUrl() {
  const raw = process.env.TEST_DATABASE_URL;
  if (!raw) {
    throw new Error('TEST_DATABASE_URL is not set');
  }

  const url = new URL(raw);
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    throw new Error('TEST_DATABASE_URL must use 127.0.0.1 or localhost');
  }

  return url;
}

function getTestDatabaseName(url) {
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!/^[a-z0-9_]+_test$/.test(name)) {
    throw new Error('TEST_DATABASE_URL database name must match ^[a-z0-9_]+_test$');
  }
  return name;
}

function quoteIdent(value) {
  return `"${value.replace(/"/g, '""')}"`;
}
