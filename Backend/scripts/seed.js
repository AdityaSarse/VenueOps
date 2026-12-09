import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

import argon2 from 'argon2';
import pg from 'pg';

const { Pool } = pg;

const HASH_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

const DEMO_VENUES = [
  { name: 'Stadium Alpha', address: '1 Alpha Way', timezone: 'UTC' },
  { name: 'Arena Beta', address: '2 Beta Way', timezone: 'UTC' },
];

const DEMO_USERS = [
  { name: 'Demo Admin', email: 'admin@venueops.local', role: 'admin', venues: [] },
  { name: 'Demo Manager', email: 'manager@venueops.local', role: 'manager', venues: ['Stadium Alpha', 'Arena Beta'] },
  { name: 'Demo Responder', email: 'responder@venueops.local', role: 'responder', venues: ['Stadium Alpha', 'Arena Beta'] },
  { name: 'Demo Reporter', email: 'reporter@venueops.local', role: 'reporter', venues: ['Stadium Alpha', 'Arena Beta'] },
];

export async function seedDemoUsers({ password, pool } = {}) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed demo users in production');
  }

  if (typeof password !== 'string' || password.length < 10) {
    throw new Error('Demo password must be at least 10 characters');
  }

  const ownPool = pool ?? createPool();
  let client;

  try {
    client = await ownPool.connect();
    await client.query('BEGIN');

    const venueIds = new Map();
    for (const venue of DEMO_VENUES) {
      const { rows } = await client.query(
        `INSERT INTO venues (name, address, timezone)
         VALUES ($1, $2, $3)
         ON CONFLICT (name) DO UPDATE SET address = EXCLUDED.address, timezone = EXCLUDED.timezone
         RETURNING id`,
        [venue.name, venue.address, venue.timezone]
      );
      venueIds.set(venue.name, rows[0].id);
    }

    for (const user of DEMO_USERS) {
      const passwordHash = await argon2.hash(password, HASH_OPTIONS);
      const { rows } = await client.query(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO NOTHING
         RETURNING id`,
        [user.name, user.email, passwordHash, user.role]
      );

      let userId = rows[0]?.id;
      if (!userId) {
        const existing = await client.query('SELECT id FROM users WHERE email = $1', [user.email]);
        userId = existing.rows[0].id;
      }

      for (const venueName of user.venues) {
        await client.query(
          `INSERT INTO user_venues (user_id, venue_id)
           VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [userId, venueIds.get(venueName)]
        );
      }
    }

    await client.query('COMMIT');
  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw error;
  } finally {
    if (client) client.release();
    if (!pool) await ownPool.end();
  }
}

function createPool() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not set');
  }
  return new Pool({ connectionString: process.env.DATABASE_URL });
}

async function promptPassword() {
  const password = await promptHidden('Demo password: ');
  if (password.length < 10) {
    throw new Error('Demo password must be at least 10 characters');
  }

  const confirmation = await promptHidden('Confirm demo password: ');
  if (password !== confirmation) {
    throw new Error('Passwords do not match');
  }

  return password;
}

function promptHidden(label) {
  const stdin = process.stdin;
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    return Promise.reject(new Error('Hidden password input requires an interactive terminal'));
  }

  return new Promise((resolve, reject) => {
    let value = '';

    const cleanup = () => {
      stdin.removeListener('keypress', onKeypress);
      stdin.removeListener('error', onError);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write('\n');
    };

    const onError = (error) => {
      cleanup();
      reject(error);
    };

    const onKeypress = (text, key) => {
      if (key?.ctrl && key.name === 'c') {
        cleanup();
        reject(new Error('Interrupted'));
        return;
      }

      if (key?.name === 'return' || key?.name === 'enter') {
        cleanup();
        resolve(value);
        return;
      }

      if (key?.name === 'backspace') {
        value = value.slice(0, -1);
        return;
      }

      if (text && text >= ' ') {
        value += text;
      }
    };

    readline.emitKeypressEvents(stdin);
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.on('keypress', onKeypress);
    stdin.on('error', onError);
    stdin.resume();
    process.stdout.write(label);
  });
}

async function main() {
  const password = await promptPassword();
  await seedDemoUsers({ password });
  process.stdout.write('Demo users seeded.\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
