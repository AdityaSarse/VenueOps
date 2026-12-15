import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/lib/logger.js';
import { hashPassword } from '../../src/lib/password.js';
import { createFakeRedis } from '../helpers/fakeRedis.js';
import {
  bootstrapTestDatabase,
  migrate,
  withAppClient,
} from './helpers/testDb.js';

const { Pool } = pg;
const SECRET = 't'.repeat(32);
const PASSWORD = 'integration-password-123';
const CONFIG = {
  NODE_ENV: 'test',
  JWT_SECRET: SECRET,
  CORS_ORIGIN: 'http://127.0.0.1:5173',
};

const TEAM_PUBLIC_KEYS = Object.freeze([
  'createdAt',
  'id',
  'isActive',
  'name',
  'type',
  'updatedAt',
  'venueId',
]);

let pool;
let app;
let passwordHash;
let adminId;
let managerId;
let alphaVenueId;
let betaVenueId;
let closedVenueId;
let adminToken;
let managerToken;
let responderToken;
let reporterToken;
let alphaResponderId;
let alphaResponderTwoId;
let cleanupAlphaTeamId;
let cleanupBetaTeamId;
let sequence = 0;

function uniqueName(prefix) {
  sequence += 1;
  return `${prefix} ${sequence}`;
}

function uniqueEmail(prefix) {
  sequence += 1;
  return `${prefix}-${sequence}@example.com`;
}

function adminAuth() {
  return { authorization: `Bearer ${adminToken}` };
}

function managerAuth() {
  return { authorization: `Bearer ${managerToken}` };
}

function responderAuth() {
  return { authorization: `Bearer ${responderToken}` };
}

function reporterAuth() {
  return { authorization: `Bearer ${reporterToken}` };
}

function login(email) {
  return request(app).post('/auth/login').send({ email, password: PASSWORD });
}

function createTeam(auth, venueId, payload) {
  return request(app).post(`/venues/${venueId}/teams`).set(auth).send(payload);
}

function listTeams(auth, venueId, query = {}) {
  return request(app).get(`/venues/${venueId}/teams`).set(auth).query(query);
}

function getTeam(auth, venueId, teamId) {
  return request(app).get(`/venues/${venueId}/teams/${teamId}`).set(auth);
}

function updateTeam(auth, venueId, teamId, payload) {
  return request(app)
    .patch(`/venues/${venueId}/teams/${teamId}`)
    .set(auth)
    .send(payload);
}

function addMember(auth, venueId, teamId, payload) {
  return request(app)
    .post(`/venues/${venueId}/teams/${teamId}/members`)
    .set(auth)
    .send(payload);
}

function updateMember(auth, venueId, teamId, userId, payload) {
  return request(app)
    .patch(`/venues/${venueId}/teams/${teamId}/members/${userId}`)
    .set(auth)
    .send(payload);
}

function removeMember(auth, venueId, teamId, userId) {
  return request(app)
    .delete(`/venues/${venueId}/teams/${teamId}/members/${userId}`)
    .set(auth);
}

function updateApiUser(auth, userId, payload) {
  return request(app).patch(`/users/${userId}`).set(auth).send(payload);
}

async function insertUser({
  name,
  email,
  role,
  venueIds = [],
  isActive = true,
}) {
  const { rows } = await pool.query(
    `INSERT INTO users
       (name, email, password_hash, role, is_active, must_change_password, token_version)
     VALUES ($1, $2, $3, $4, $5, false, 0)
     RETURNING id`,
    [name, email.toLowerCase(), passwordHash, role, isActive],
  );

  const userId = rows[0].id;

  for (const venueId of venueIds) {
    await pool.query('INSERT INTO user_venues (user_id, venue_id) VALUES ($1, $2)', [
      userId,
      venueId,
    ]);
  }

  return userId;
}

async function insertVenue(name, isActive = true) {
  const { rows } = await pool.query(
    `INSERT INTO venues (name, address, timezone, is_active)
     VALUES ($1, NULL, 'UTC', $2)
     RETURNING id`,
    [name, isActive],
  );
  return rows[0].id;
}

async function latestAuditId() {
  const { rows } = await pool.query('SELECT COALESCE(MAX(id), 0)::text AS id FROM audit_log');
  return rows[0].id;
}

async function auditsSince(id) {
  const { rows } = await pool.query(
    `SELECT id::text, actor_id, action, entity_type, entity_id, details, created_at
     FROM audit_log
     WHERE id > $1::bigint
     ORDER BY id`,
    [id],
  );
  return rows;
}

async function teamMembershipVenueIds(userId) {
  const { rows } = await pool.query(
    `SELECT t.venue_id
     FROM team_members tm
     JOIN teams t ON t.id = tm.team_id
     WHERE tm.user_id = $1
     ORDER BY t.venue_id`,
    [userId],
  );
  return rows.map((row) => row.venue_id);
}

function expectPublicTeam(team) {
  expect(Object.keys(team).sort()).toEqual([...TEAM_PUBLIC_KEYS].sort());
  expect(team).not.toHaveProperty('venue_id');
  expect(team).not.toHaveProperty('is_active');
  expect(team).not.toHaveProperty('created_at');
  expect(team).not.toHaveProperty('updated_at');
}

function expectPublicMember(member, { includeEmail = true } = {}) {
  const keys = ['id', 'isLead', 'name', 'role'];
  if (includeEmail) {
    keys.push('email');
  }
  expect(Object.keys(member).sort()).toEqual(keys.sort());
  expect(member).not.toHaveProperty('is_lead');
}

async function createCleanupTarget(label) {
  const userId = await insertUser({
    name: uniqueName(`${label} Target`),
    email: uniqueEmail(label),
    role: 'manager',
    venueIds: [alphaVenueId, betaVenueId],
  });

  const alphaMembership = await addMember(adminAuth(), alphaVenueId, cleanupAlphaTeamId, {
    userId,
  });
  expect(alphaMembership.status).toBe(201);

  const betaMembership = await addMember(adminAuth(), betaVenueId, cleanupBetaTeamId, {
    userId,
  });
  expect(betaMembership.status).toBe(201);

  return userId;
}

function membershipVenueIdsSorted(venueIds) {
  return [...venueIds].sort();
}

beforeAll(async () => {
  if (!process.env.TEST_APP_DATABASE_URL) {
    throw new Error('TEST_APP_DATABASE_URL is not set');
  }

  await bootstrapTestDatabase();
  await migrate('up');
  passwordHash = await hashPassword(PASSWORD);
  pool = new Pool({ connectionString: process.env.TEST_APP_DATABASE_URL });

  alphaVenueId = await insertVenue('Alpha Arena');
  betaVenueId = await insertVenue('Beta Hall');
  closedVenueId = await insertVenue('Closed Site', false);

  adminId = await insertUser({
    name: 'Team Admin',
    email: 'team-admin@example.com',
    role: 'admin',
  });
  managerId = await insertUser({
    name: 'Team Manager',
    email: 'team-manager@example.com',
    role: 'manager',
    venueIds: [alphaVenueId],
  });
  await insertUser({
    name: 'Team Responder',
    email: 'team-responder@example.com',
    role: 'responder',
    venueIds: [betaVenueId],
  });
  await insertUser({
    name: 'Team Reporter',
    email: 'team-reporter@example.com',
    role: 'reporter',
    venueIds: [alphaVenueId],
  });
  alphaResponderId = await insertUser({
    name: 'Alpha Responder',
    email: 'alpha-responder@example.com',
    role: 'responder',
    venueIds: [alphaVenueId],
  });
  alphaResponderTwoId = await insertUser({
    name: 'Alpha Responder Two',
    email: 'alpha-responder-two@example.com',
    role: 'responder',
    venueIds: [alphaVenueId],
  });

  app = createApp({
    config: CONFIG,
    logger: createLogger({ level: 'silent' }),
    pool,
    redis: createFakeRedis(),
  });

  adminToken = (await login('team-admin@example.com')).body.accessToken;
  managerToken = (await login('team-manager@example.com')).body.accessToken;
  responderToken = (await login('team-responder@example.com')).body.accessToken;
  reporterToken = (await login('team-reporter@example.com')).body.accessToken;

  const cleanupAlphaTeam = await createTeam(adminAuth(), alphaVenueId, {
    name: uniqueName('Cleanup Alpha Team'),
    type: 'operations',
  });
  expect(cleanupAlphaTeam.status).toBe(201);
  cleanupAlphaTeamId = cleanupAlphaTeam.body.team.id;

  const cleanupBetaTeam = await createTeam(adminAuth(), betaVenueId, {
    name: uniqueName('Cleanup Beta Team'),
    type: 'operations',
  });
  expect(cleanupBetaTeam.status).toBe(201);
  cleanupBetaTeamId = cleanupBetaTeam.body.team.id;
});

afterAll(async () => {
  if (pool) {
    await pool.end();
  }
});

describe('teams integration through the app role', () => {
  it('creates, lists, gets, updates, deactivates, and reactivates a team with audits', async () => {
    const beforeCreate = await latestAuditId();
    const name = uniqueName('Lifecycle Team');

    const created = await createTeam(adminAuth(), alphaVenueId, {
      name,
      type: 'security',
    });
    expect(created.status).toBe(201);
    expectPublicTeam(created.body.team);
    expect(created.body.team).toMatchObject({
      venueId: alphaVenueId,
      name,
      type: 'security',
      isActive: true,
    });
    const teamId = created.body.team.id;

    const listed = await listTeams(adminAuth(), alphaVenueId, { limit: 200 });
    expect(listed.status).toBe(200);
    expect(listed.body.data.map((team) => team.id)).toContain(teamId);

    const fetched = await getTeam(adminAuth(), alphaVenueId, teamId);
    expect(fetched.status).toBe(200);
    expect(fetched.body.team).toMatchObject({
      id: teamId,
      venueId: alphaVenueId,
      name,
      members: [],
    });

    const updatedName = uniqueName('Lifecycle Updated');
    const updated = await updateTeam(adminAuth(), alphaVenueId, teamId, {
      name: updatedName,
      type: 'medical',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.team).toMatchObject({
      id: teamId,
      name: updatedName,
      type: 'medical',
    });

    const deactivated = await updateTeam(adminAuth(), alphaVenueId, teamId, {
      isActive: false,
    });
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.team.isActive).toBe(false);

    const adminInactiveGet = await getTeam(adminAuth(), alphaVenueId, teamId);
    expect(adminInactiveGet.status).toBe(200);
    expect(adminInactiveGet.body.team.isActive).toBe(false);

    const managerInactiveGet = await getTeam(managerAuth(), alphaVenueId, teamId);
    expect(managerInactiveGet.status).toBe(404);
    expect(managerInactiveGet.body.error).toMatchObject({ code: 'NOT_FOUND' });

    const managerInactiveList = await listTeams(managerAuth(), alphaVenueId, {
      limit: 200,
    });
    expect(managerInactiveList.status).toBe(200);
    expect(managerInactiveList.body.data.map((team) => team.id)).not.toContain(teamId);

    const adminInactiveList = await listTeams(adminAuth(), alphaVenueId, {
      active: 'false',
      limit: 200,
    });
    expect(adminInactiveList.status).toBe(200);
    expect(adminInactiveList.body.data.map((team) => team.id)).toContain(teamId);

    const managerInactiveFilter = await listTeams(managerAuth(), alphaVenueId, {
      active: 'false',
    });
    expect(managerInactiveFilter.status).toBe(400);
    expect(managerInactiveFilter.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
    });

    const reactivated = await updateTeam(adminAuth(), alphaVenueId, teamId, {
      isActive: true,
    });
    expect(reactivated.status).toBe(200);
    expect(reactivated.body.team.isActive).toBe(true);

    const audits = (await auditsSince(beforeCreate)).sort((left, right) => {
      const byCreatedAt =
        new Date(left.created_at).getTime() - new Date(right.created_at).getTime();
      if (byCreatedAt !== 0) {
        return byCreatedAt;
      }
      return left.id.localeCompare(right.id);
    });
    expect(audits.map((audit) => audit.action)).toEqual([
      'team.created',
      'team.updated',
      'team.deactivated',
      'team.reactivated',
    ]);
    expect(audits.every((audit) => audit.actor_id === adminId)).toBe(true);
    expect(audits.every((audit) => audit.entity_id === teamId)).toBe(true);
    expect(audits[1].details).toMatchObject({
      changedFields: ['name', 'type'],
      before: { name, type: 'security', isActive: true },
      after: { name: updatedName, type: 'medical', isActive: true },
    });
  });

  it('rejects a case-insensitive duplicate team name without an audit row', async () => {
    const name = uniqueName('Duplicate Team');
    const first = await createTeam(adminAuth(), alphaVenueId, {
      name,
      type: 'security',
    });
    expect(first.status).toBe(201);

    const beforeDuplicateCreate = await latestAuditId();
    const duplicateCreate = await createTeam(adminAuth(), alphaVenueId, {
      name: `  ${name.toUpperCase()}  `,
      type: 'security',
    });
    expect(duplicateCreate.status).toBe(409);
    expect(duplicateCreate.body.error).toMatchObject({ code: 'NAME_TAKEN' });
    expect(await auditsSince(beforeDuplicateCreate)).toHaveLength(0);

    const secondName = uniqueName('Duplicate Other');
    const second = await createTeam(adminAuth(), alphaVenueId, {
      name: secondName,
      type: 'security',
    });
    expect(second.status).toBe(201);
    const secondId = second.body.team.id;

    const beforeDuplicateUpdate = await latestAuditId();
    const duplicateUpdate = await updateTeam(adminAuth(), alphaVenueId, secondId, {
      name: name.toLowerCase(),
    });
    expect(duplicateUpdate.status).toBe(409);
    expect(duplicateUpdate.body.error).toMatchObject({ code: 'NAME_TAKEN' });
    expect(await auditsSince(beforeDuplicateUpdate)).toHaveLength(0);

    const fetchedSecond = await getTeam(adminAuth(), alphaVenueId, secondId);
    expect(fetchedSecond.status).toBe(200);
    expect(fetchedSecond.body.team.name).toBe(secondName);
  });

  it('rejects team creation in an inactive venue without an audit row', async () => {
    const beforeCreate = await latestAuditId();

    const response = await createTeam(adminAuth(), closedVenueId, {
      name: uniqueName('Closed Venue Team'),
      type: 'security',
    });

    expect(response.status).toBe(409);
    expect(response.body.error).toMatchObject({ code: 'VENUE_INACTIVE' });
    expect(await auditsSince(beforeCreate)).toHaveLength(0);
  });

  it('filters teams by type and active state for admins', async () => {
    const venueId = await insertVenue(uniqueName('Filter Venue'));

    const security = await createTeam(adminAuth(), venueId, {
      name: uniqueName('Filter Security'),
      type: 'security',
    });
    expect(security.status).toBe(201);

    const medical = await createTeam(adminAuth(), venueId, {
      name: uniqueName('Filter Medical'),
      type: 'medical',
    });
    expect(medical.status).toBe(201);

    const inactive = await createTeam(adminAuth(), venueId, {
      name: uniqueName('Filter Inactive'),
      type: 'operations',
      isActive: false,
    });
    expect(inactive.status).toBe(201);
    const inactiveId = inactive.body.team.id;

    const securityList = await listTeams(adminAuth(), venueId, {
      type: 'security',
      limit: 200,
    });
    expect(securityList.status).toBe(200);
    expect(securityList.body.data.map((team) => team.id)).toEqual([
      security.body.team.id,
    ]);

    const activeList = await listTeams(adminAuth(), venueId, {
      active: 'true',
      limit: 200,
    });
    expect(activeList.status).toBe(200);
    expect(activeList.body.data.map((team) => team.id).sort()).toEqual(
      [security.body.team.id, medical.body.team.id].sort(),
    );

    const inactiveList = await listTeams(adminAuth(), venueId, {
      active: 'false',
      limit: 200,
    });
    expect(inactiveList.status).toBe(200);
    expect(inactiveList.body.data.map((team) => team.id)).toEqual([inactiveId]);

    const inactiveGet = await getTeam(adminAuth(), venueId, inactiveId);
    expect(inactiveGet.status).toBe(200);
    expect(inactiveGet.body.team.isActive).toBe(false);
  });

  it('paginates by created_at DESC and id DESC', async () => {
    const venueId = await insertVenue(uniqueName('Pagination Venue'));

    const first = await createTeam(adminAuth(), venueId, {
      name: uniqueName('Pagination One'),
      type: 'security',
    });
    expect(first.status).toBe(201);
    const firstId = first.body.team.id;

    const second = await createTeam(adminAuth(), venueId, {
      name: uniqueName('Pagination Two'),
      type: 'medical',
    });
    expect(second.status).toBe(201);
    const secondId = second.body.team.id;

    const third = await createTeam(adminAuth(), venueId, {
      name: uniqueName('Pagination Three'),
      type: 'operations',
    });
    expect(third.status).toBe(201);
    const thirdId = third.body.team.id;

    const tiedCreatedAt = '2026-01-03T00:00:00.000Z';
    const olderCreatedAt = '2026-01-02T00:00:00.000Z';

    await pool.query('UPDATE teams SET created_at = $2 WHERE id = $1', [
      firstId,
      tiedCreatedAt,
    ]);
    await pool.query('UPDATE teams SET created_at = $2 WHERE id = $1', [
      secondId,
      tiedCreatedAt,
    ]);
    await pool.query('UPDATE teams SET created_at = $2 WHERE id = $1', [
      thirdId,
      olderCreatedAt,
    ]);

    const expectedTieOrder = [firstId, secondId].sort().reverse();

    const firstPage = await listTeams(adminAuth(), venueId, { limit: 2 });
    expect(firstPage.status).toBe(200);
    expect(firstPage.body.data.map((team) => team.id)).toEqual(expectedTieOrder);
    expect(firstPage.body.nextCursor).toEqual(expect.any(String));

    const secondPage = await listTeams(adminAuth(), venueId, {
      limit: 2,
      cursor: firstPage.body.nextCursor,
    });
    expect(secondPage.status).toBe(200);
    expect(secondPage.body.data.map((team) => team.id)).toEqual([thirdId]);
    expect(secondPage.body.nextCursor).toBeNull();
  });

  it('enforces venue isolation for all roles and for cross-venue team ids', async () => {
    const alphaTeam = await createTeam(adminAuth(), alphaVenueId, {
      name: uniqueName('Isolation Alpha'),
      type: 'security',
    });
    expect(alphaTeam.status).toBe(201);
    const alphaTeamId = alphaTeam.body.team.id;

    const betaTeam = await createTeam(adminAuth(), betaVenueId, {
      name: uniqueName('Isolation Beta'),
      type: 'security',
    });
    expect(betaTeam.status).toBe(201);
    const betaTeamId = betaTeam.body.team.id;

    const cases = [
      {
        auth: managerAuth(),
        ownVenueId: alphaVenueId,
        otherVenueId: betaVenueId,
        ownTeamId: alphaTeamId,
        otherTeamId: betaTeamId,
      },
      {
        auth: responderAuth(),
        ownVenueId: betaVenueId,
        otherVenueId: alphaVenueId,
        ownTeamId: betaTeamId,
        otherTeamId: alphaTeamId,
      },
      {
        auth: reporterAuth(),
        ownVenueId: alphaVenueId,
        otherVenueId: betaVenueId,
        ownTeamId: alphaTeamId,
        otherTeamId: betaTeamId,
      },
    ];

    for (const testCase of cases) {
      const ownList = await listTeams(testCase.auth, testCase.ownVenueId, {
        limit: 200,
      });
      expect(ownList.status).toBe(200);
      expect(ownList.body.data.map((team) => team.id)).toContain(
        testCase.ownTeamId,
      );
      expect(ownList.body.data.map((team) => team.id)).not.toContain(
        testCase.otherTeamId,
      );
      expect(
        ownList.body.data.every((team) => team.venueId === testCase.ownVenueId),
      ).toBe(true);

      const ownGet = await getTeam(
        testCase.auth,
        testCase.ownVenueId,
        testCase.ownTeamId,
      );
      expect(ownGet.status).toBe(200);

      const otherList = await listTeams(testCase.auth, testCase.otherVenueId);
      expect(otherList.status).toBe(404);
      expect(otherList.body.error).toMatchObject({ code: 'NOT_FOUND' });

      const otherGet = await getTeam(
        testCase.auth,
        testCase.otherVenueId,
        testCase.otherTeamId,
      );
      expect(otherGet.status).toBe(404);
      expect(otherGet.body.error).toMatchObject({ code: 'NOT_FOUND' });
    }

    const adminAlpha = await getTeam(adminAuth(), alphaVenueId, alphaTeamId);
    expect(adminAlpha.status).toBe(200);

    const adminBeta = await getTeam(adminAuth(), betaVenueId, betaTeamId);
    expect(adminBeta.status).toBe(200);

    const adminCrossVenue = await getTeam(adminAuth(), alphaVenueId, betaTeamId);
    expect(adminCrossVenue.status).toBe(404);
    expect(adminCrossVenue.body.error).toMatchObject({ code: 'NOT_FOUND' });

    const managerCrossVenue = await getTeam(managerAuth(), alphaVenueId, betaTeamId);
    expect(managerCrossVenue.status).toBe(404);
    expect(managerCrossVenue.body.error).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('adds and removes members, supports multiple teams, replaces leads, and hides emails from reporters', async () => {
    const teamA = await createTeam(adminAuth(), alphaVenueId, {
      name: uniqueName('Members Team A'),
      type: 'medical',
    });
    expect(teamA.status).toBe(201);
    const teamAId = teamA.body.team.id;

    const teamB = await createTeam(adminAuth(), alphaVenueId, {
      name: uniqueName('Members Team B'),
      type: 'operations',
    });
    expect(teamB.status).toBe(201);
    const teamBId = teamB.body.team.id;

    const addA = await addMember(adminAuth(), alphaVenueId, teamAId, {
      userId: alphaResponderId,
    });
    expect(addA.status).toBe(201);
    expectPublicMember(addA.body.member);
    expect(addA.body.member).toMatchObject({
      id: alphaResponderId,
      role: 'responder',
      isLead: false,
    });

    const addAToSecondTeam = await addMember(adminAuth(), alphaVenueId, teamBId, {
      userId: alphaResponderId,
    });
    expect(addAToSecondTeam.status).toBe(201);

    const reporterView = await getTeam(reporterAuth(), alphaVenueId, teamAId);
    expect(reporterView.status).toBe(200);
    const reporterMember = reporterView.body.team.members.find(
      (member) => member.id === alphaResponderId,
    );
    expectPublicMember(reporterMember, { includeEmail: false });

    const addManagerLead = await addMember(adminAuth(), alphaVenueId, teamAId, {
      userId: managerId,
      isLead: true,
    });
    expect(addManagerLead.status).toBe(201);
    expect(addManagerLead.body.member.isLead).toBe(true);

    const beforeLeadReplacement = await latestAuditId();
    const addSecondLead = await addMember(adminAuth(), alphaVenueId, teamAId, {
      userId: alphaResponderTwoId,
      isLead: true,
    });
    expect(addSecondLead.status).toBe(201);
    expect(addSecondLead.body.member.isLead).toBe(true);

    const afterLeadReplacement = await getTeam(adminAuth(), alphaVenueId, teamAId);
    expect(afterLeadReplacement.status).toBe(200);
    const leadsAfterAdd = afterLeadReplacement.body.team.members.filter(
      (member) => member.isLead,
    );
    expect(leadsAfterAdd.map((member) => member.id)).toEqual([
      alphaResponderTwoId,
    ]);
    expect(
      afterLeadReplacement.body.team.members.find(
        (member) => member.id === managerId,
      ).isLead,
    ).toBe(false);

    const replacementAudits = await auditsSince(beforeLeadReplacement);
    expect(replacementAudits).toHaveLength(1);
    expect(replacementAudits[0]).toMatchObject({
      action: 'team.member_added',
      entity_type: 'team',
      entity_id: teamAId,
    });
    expect(replacementAudits[0].details).toMatchObject({
      previousLeadUserId: managerId,
      after: {
        userId: alphaResponderTwoId,
        role: 'responder',
        isLead: true,
      },
    });

    const beforeLeadUpdate = await latestAuditId();
    const updateLead = await updateMember(
      adminAuth(),
      alphaVenueId,
      teamAId,
      managerId,
      { isLead: true },
    );
    expect(updateLead.status).toBe(200);
    expect(updateLead.body.member.isLead).toBe(true);

    const afterLeadUpdate = await getTeam(adminAuth(), alphaVenueId, teamAId);
    expect(afterLeadUpdate.status).toBe(200);
    const leadsAfterUpdate = afterLeadUpdate.body.team.members.filter(
      (member) => member.isLead,
    );
    expect(leadsAfterUpdate.map((member) => member.id)).toEqual([managerId]);
    expect(
      afterLeadUpdate.body.team.members.find(
        (member) => member.id === alphaResponderTwoId,
      ).isLead,
    ).toBe(false);

    const leadUpdateAudits = await auditsSince(beforeLeadUpdate);
    expect(leadUpdateAudits).toHaveLength(1);
    expect(leadUpdateAudits[0]).toMatchObject({
      action: 'team.lead_changed',
      entity_type: 'team',
      entity_id: teamAId,
    });
    expect(leadUpdateAudits[0].details).toMatchObject({
      previousLeadUserId: alphaResponderTwoId,
      newLeadUserId: managerId,
      before: { userId: managerId, isLead: false },
      after: { userId: managerId, isLead: true },
    });

    const beforeRemove = await latestAuditId();
    const removed = await removeMember(
      adminAuth(),
      alphaVenueId,
      teamAId,
      alphaResponderId,
    );
    expect(removed.status).toBe(204);

    const afterRemove = await getTeam(adminAuth(), alphaVenueId, teamAId);
    expect(afterRemove.status).toBe(200);
    expect(afterRemove.body.team.members.map((member) => member.id)).not.toContain(
      alphaResponderId,
    );

    const secondTeamAfterRemove = await getTeam(
      adminAuth(),
      alphaVenueId,
      teamBId,
    );
    expect(secondTeamAfterRemove.status).toBe(200);
    expect(
      secondTeamAfterRemove.body.team.members.map((member) => member.id),
    ).toContain(alphaResponderId);

    const removeAudits = await auditsSince(beforeRemove);
    expect(removeAudits).toHaveLength(1);
    expect(removeAudits[0]).toMatchObject({
      action: 'team.member_removed',
      entity_type: 'team',
      entity_id: teamAId,
    });
    expect(removeAudits[0].details).toMatchObject({
      before: { userId: alphaResponderId, isLead: false },
      after: null,
    });
  });

  it('rejects adding a member to an inactive team without an audit row', async () => {
    const inactiveTeam = await createTeam(adminAuth(), alphaVenueId, {
      name: uniqueName('Inactive Members Team'),
      type: 'operations',
      isActive: false,
    });
    expect(inactiveTeam.status).toBe(201);
    const inactiveTeamId = inactiveTeam.body.team.id;

    const targetUserId = await insertUser({
      name: uniqueName('Inactive Team Target'),
      email: uniqueEmail('inactive-team-target'),
      role: 'responder',
      venueIds: [alphaVenueId],
    });

    const beforeAdd = await latestAuditId();
    const response = await addMember(adminAuth(), alphaVenueId, inactiveTeamId, {
      userId: targetUserId,
    });

    expect(response.status).toBe(409);
    expect(response.body.error).toMatchObject({ code: 'MEMBER_NOT_ELIGIBLE' });
    expect(await auditsSince(beforeAdd)).toHaveLength(0);
  });

  it('removes a deactivated user from team member responses', async () => {
    const team = await createTeam(adminAuth(), alphaVenueId, {
      name: uniqueName('Deactivated Member Team'),
      type: 'medical',
    });
    expect(team.status).toBe(201);
    const teamId = team.body.team.id;

    const userId = await insertUser({
      name: uniqueName('Deactivated Member'),
      email: uniqueEmail('deactivated-member'),
      role: 'responder',
      venueIds: [alphaVenueId],
    });

    const addResponse = await addMember(adminAuth(), alphaVenueId, teamId, {
      userId,
    });
    expect(addResponse.status).toBe(201);

    const deactivated = await updateApiUser(adminAuth(), userId, {
      isActive: false,
    });
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.user.isActive).toBe(false);

    const teamAfterDeactivation = await getTeam(adminAuth(), alphaVenueId, teamId);
    expect(teamAfterDeactivation.status).toBe(200);
    expect(
      teamAfterDeactivation.body.team.members.map((member) => member.id),
    ).not.toContain(userId);
  });

  it('removes all memberships when a manager is promoted to admin', async () => {
    const userId = await createCleanupTarget('cleanup-admin');

    const response = await updateApiUser(adminAuth(), userId, { role: 'admin' });
    expect(response.status).toBe(200);
    expect(response.body.user.role).toBe('admin');
    expect(await teamMembershipVenueIds(userId)).toEqual([]);
  });

  it('removes all memberships when a manager becomes a reporter', async () => {
    const userId = await createCleanupTarget('cleanup-reporter');

    const response = await updateApiUser(adminAuth(), userId, { role: 'reporter' });
    expect(response.status).toBe(200);
    expect(response.body.user.role).toBe('reporter');
    expect(await teamMembershipVenueIds(userId)).toEqual([]);
  });

  it('removes only the removed venue memberships when venue access is removed', async () => {
    const userId = await createCleanupTarget('cleanup-venue');

    const response = await updateApiUser(adminAuth(), userId, {
      venueIds: [alphaVenueId],
    });
    expect(response.status).toBe(200);
    expect(response.body.user.venues.map((venue) => venue.id)).toEqual([
      alphaVenueId,
    ]);
    expect(membershipVenueIdsSorted(await teamMembershipVenueIds(userId))).toEqual(
      [alphaVenueId],
    );
  });

  it('keeps memberships when a manager becomes a responder', async () => {
    const userId = await createCleanupTarget('cleanup-responder');

    const response = await updateApiUser(adminAuth(), userId, {
      role: 'responder',
    });
    expect(response.status).toBe(200);
    expect(response.body.user.role).toBe('responder');
    expect(membershipVenueIdsSorted(await teamMembershipVenueIds(userId))).toEqual(
      membershipVenueIdsSorted([alphaVenueId, betaVenueId]),
    );
  });

  it('does not allow the app role to delete teams but allows deleting team_members', async () => {
    await expect(
      withAppClient((client) => client.query('DELETE FROM teams WHERE false')),
    ).rejects.toMatchObject({ code: '42501' });

    const result = await withAppClient((client) =>
      client.query('DELETE FROM team_members WHERE false'),
    );
    expect(result.rowCount).toBe(0);
  });
});
