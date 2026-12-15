import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createVenueScope } from '../../src/lib/venueScope.js';
import { createTeamsRepository } from '../../src/modules/teams/teams.repository.js';
import { createTeamsService } from '../../src/modules/teams/teams.service.js';
import { bootstrapTestDatabase, migrate } from './helpers/testDb.js';

const { Pool } = pg;
const SCOPE = createVenueScope({ role: 'admin' });

let setupPool;
let poolA;
let poolB;
let repositoryA;
let repositoryB;
let serviceA;
let serviceB;
let adminId;
let sequence = 0;

function uniqueName(prefix) {
  sequence += 1;
  return `${prefix} ${sequence}`;
}

function uniqueEmail(prefix) {
  sequence += 1;
  return `${prefix}-${sequence}@example.com`;
}

function createBarrier(label) {
  let arrived = 0;
  let release;
  let timer;

  const barrier = new Promise((resolve, reject) => {
    release = () => {
      clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(() => {
      const error = new Error(`${label} barrier timed out after 5000ms`);
      error.code = 'BARRIER_TIMEOUT';
      reject(error);
    }, 5000);
    timer.unref?.();
  });

  return async function waitAtBarrier() {
    arrived += 1;
    if (arrived === 2) {
      release();
    }
    await barrier;
  };
}

async function insertVenue(prefix) {
  const { rows } = await setupPool.query(
    `INSERT INTO venues (name, address, timezone, is_active)
     VALUES ($1, NULL, 'UTC', true)
     RETURNING id`,
    [uniqueName(prefix)],
  );
  return rows[0].id;
}

async function insertUser(prefix, venueId) {
  const { rows } = await setupPool.query(
    `INSERT INTO users
       (name, email, password_hash, role, is_active, must_change_password, token_version)
     VALUES ($1, $2, 'hash', 'responder', true, false, 0)
     RETURNING id`,
    [uniqueName(prefix), uniqueEmail(prefix)],
  );
  const userId = rows[0].id;
  await setupPool.query('INSERT INTO user_venues (user_id, venue_id) VALUES ($1, $2)', [
    userId,
    venueId,
  ]);
  return userId;
}

async function insertTeam(venueId, prefix) {
  const { rows } = await setupPool.query(
    `INSERT INTO teams (venue_id, name, type, is_active)
     VALUES ($1, $2, 'security', true)
     RETURNING id`,
    [venueId, uniqueName(prefix)],
  );
  return rows[0].id;
}

async function insertTeamMember(teamId, userId, isLead = false) {
  await setupPool.query(
    `INSERT INTO team_members (team_id, user_id, is_lead)
     VALUES ($1, $2, $3)`,
    [teamId, userId, isLead],
  );
}

async function teamLeads(teamId) {
  const { rows } = await setupPool.query(
    `SELECT user_id, is_lead
     FROM team_members
     WHERE team_id = $1
     ORDER BY user_id`,
    [teamId],
  );
  return rows;
}

function setLead(service, venueId, teamId, userId) {
  return service.updateMember({
    actorId: adminId,
    actorRole: 'admin',
    scope: SCOPE,
    venueId,
    teamId,
    userId,
    input: { isLead: true },
    ip: '127.0.0.1',
  });
}

function createUnlockedLeadRepository(repository, barrier) {
  return {
    ...repository,
    lockTeamForWrite: async ({ teamId }) => ({ id: teamId }),
    clearTeamLead: async (...args) => {
      await barrier();
      return repository.clearTeamLead(...args);
    },
  };
}

function expectAllFulfilled(results) {
  const rejected = results.find((result) => result.status === 'rejected');
  if (rejected) {
    throw rejected.reason;
  }

  expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
}

beforeAll(async () => {
  if (!process.env.TEST_APP_DATABASE_URL) {
    throw new Error('TEST_APP_DATABASE_URL is not set');
  }

  await bootstrapTestDatabase();
  await migrate('up');

  const connectionString = process.env.TEST_APP_DATABASE_URL;
  setupPool = new Pool({ connectionString, max: 2 });
  poolA = new Pool({ connectionString, max: 1 });
  poolB = new Pool({ connectionString, max: 1 });

  const admin = await setupPool.query(
    `INSERT INTO users
       (name, email, password_hash, role, is_active, must_change_password, token_version)
     VALUES ($1, $2, 'hash', 'admin', true, false, 0)
     RETURNING id`,
    [uniqueName('Lead Audit Admin'), uniqueEmail('lead-audit-admin')],
  );
  adminId = admin.rows[0].id;

  repositoryA = createTeamsRepository({ pool: poolA });
  repositoryB = createTeamsRepository({ pool: poolB });
  serviceA = createTeamsService({ repository: repositoryA });
  serviceB = createTeamsService({ repository: repositoryB });
});

afterAll(async () => {
  if (setupPool) {
    await setupPool.end();
  }
  if (poolA) {
    await poolA.end();
  }
  if (poolB) {
    await poolB.end();
  }
});

describe('team lead concurrency through the app role', () => {
  it(
    'serializes two concurrent lead changes through the real team lock',
    async () => {
      const venueId = await insertVenue('Concurrent Leads Venue');
      const teamId = await insertTeam(venueId, 'Concurrent Leads Team');
      const memberAId = await insertUser('Concurrent Lead A', venueId);
      const memberBId = await insertUser('Concurrent Lead B', venueId);

      await insertTeamMember(teamId, memberAId);
      await insertTeamMember(teamId, memberBId);

      const results = await Promise.allSettled([
        setLead(serviceA, venueId, teamId, memberAId),
        setLead(serviceB, venueId, teamId, memberBId),
      ]);

      expectAllFulfilled(results);

      const rows = await teamLeads(teamId);
      const leads = rows.filter((row) => row.is_lead);
      expect(leads).toHaveLength(1);
      expect([memberAId, memberBId]).toContain(leads[0].user_id);
    },
    5_000,
  );

  it(
    'negative control: without the team row lock, concurrent lead updates hit the partial unique index',
    async () => {
      const venueId = await insertVenue('Unlocked Leads Venue');
      const teamId = await insertTeam(venueId, 'Unlocked Leads Team');
      const existingLeadId = await insertUser('Existing Lead', venueId);
      const memberAId = await insertUser('Unlocked Lead A', venueId);
      const memberBId = await insertUser('Unlocked Lead B', venueId);

      await insertTeamMember(teamId, existingLeadId, true);
      await insertTeamMember(teamId, memberAId);
      await insertTeamMember(teamId, memberBId);

      const barrier = createBarrier('unlocked-lead-change');
      const unlockedServiceA = createTeamsService({
        repository: createUnlockedLeadRepository(repositoryA, barrier),
      });
      const unlockedServiceB = createTeamsService({
        repository: createUnlockedLeadRepository(repositoryB, barrier),
      });

      const results = await Promise.allSettled([
        setLead(unlockedServiceA, venueId, teamId, memberAId),
        setLead(unlockedServiceB, venueId, teamId, memberBId),
      ]);

      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      const rejected = results.filter((result) => result.status === 'rejected');
      const conflicts = rejected.filter(
        (result) => result.reason?.code === '23505',
      );

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0].reason).toMatchObject({
        code: '23505',
        constraint: 'team_members_one_lead_key',
      });

      const rows = await teamLeads(teamId);
      const leads = rows.filter((row) => row.is_lead);
      expect(leads).toHaveLength(1);
      expect([memberAId, memberBId]).toContain(leads[0].user_id);
      expect(leads[0].user_id).not.toBe(existingLeadId);
    },
    5_000,
  );
});
