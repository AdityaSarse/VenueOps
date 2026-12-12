import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

import { hashPassword } from '../src/lib/password.js';
import { hashRefreshToken, verifyAccessToken } from '../src/lib/tokens.js';
import {
  DEFAULT_PASSWORD,
  SECRET,
  createAuthTestApp,
  createFakeAuthRepository,
  getRefreshCookie,
  makeFakeUser,
} from './helpers/authTestApp.js';

const PASSWORD = DEFAULT_PASSWORD;
const NEW_PASSWORD = 'brand-new-password-456';

const VENUE_ALPHA = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Alpha Arena',
  address: '1 Alpha Way',
  timezone: 'UTC',
  isActive: true,
};

const VENUE_BETA = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Beta Hall',
  address: '2 Beta Way',
  timezone: 'UTC',
  isActive: true,
};

const VENUE_HIDDEN = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Closed Site',
  address: null,
  timezone: 'UTC',
  isActive: false,
};

let passwordHash;

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

function setup({ manager: managerOverrides = {}, extraUsers = [] } = {}) {
  const { repository, state } = createFakeAuthRepository();
  const manager = makeFakeUser({
    name: 'Manager',
    email: 'manager@example.com',
    passwordHash,
    role: 'manager',
    venues: [VENUE_BETA, VENUE_ALPHA, VENUE_HIDDEN],
    ...managerOverrides,
  });

  state.users.push(manager, ...extraUsers);

  const { app } = createAuthTestApp({ repository });
  return { app, state, repository, manager };
}

function login(app, email = 'manager@example.com', password = PASSWORD) {
  return request(app).post('/auth/login').send({ email, password });
}

describe('auth routes', () => {
  it('logs in, sets a strict refresh cookie, and returns safe user data', async () => {
    const { app, state, manager } = setup();

    const response = await login(app);

    expect(response.status).toBe(200);
    expect(response.body.user).toEqual({
      id: manager.id,
      name: 'Manager',
      email: 'manager@example.com',
      role: 'manager',
      isActive: true,
      mustChangePassword: false,
    });
    expect(response.body).not.toHaveProperty('refreshToken');

    const payload = verifyAccessToken(response.body.accessToken, SECRET);
    expect(payload).toMatchObject({ sub: manager.id, role: 'manager', ver: 0 });

    const cookie = getRefreshCookie(response);
    const setCookie = response.headers['set-cookie'].join(';');
    expect(cookie).toBeTruthy();
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(setCookie).toMatch(/Path=\/auth/i);

    expect(state.refreshTokens).toHaveLength(1);
    expect(state.refreshTokens[0].tokenHash).toBe(hashRefreshToken(cookie));

    const audit = state.audits.at(-1);
    expect(audit).toMatchObject({
      actorId: manager.id,
      action: 'auth.login_succeeded',
      entityType: 'user',
      entityId: manager.id,
    });
    expect(JSON.stringify(audit)).not.toContain(PASSWORD);
    expect(JSON.stringify(audit)).not.toContain(cookie);
    expect(JSON.stringify(audit)).not.toContain(passwordHash);
  });

  it('returns identical 401 bodies for wrong password, unknown email, and inactive users', async () => {
    const inactive = makeFakeUser({
      name: 'Inactive',
      email: 'inactive@example.com',
      passwordHash,
      role: 'responder',
      isActive: false,
    });
    const { app, state } = setup({ extraUsers: [inactive] });

    const attempts = [
      { email: 'manager@example.com', password: 'wrong-password' },
      { email: 'missing@example.com', password: 'wrong-password' },
      { email: 'inactive@example.com', password: PASSWORD },
    ];

    const responses = [];
    for (const attempt of attempts) {
      const response = await request(app)
        .post('/auth/login')
        .set('x-request-id', 'same-request-id')
        .send(attempt);
      expect(response.status).toBe(401);
      responses.push(response.body);
    }

    expect(responses[0]).toEqual(responses[1]);
    expect(responses[1]).toEqual(responses[2]);
    expect(responses[0].error).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password.',
    });

    const failures = state.audits.filter((audit) => audit.action === 'auth.login_failed');
    expect(failures).toHaveLength(3);
    expect(failures.map((audit) => audit.details.reason).sort()).toEqual([
      'inactive_account',
      'invalid_password',
      'unknown_email',
    ]);

    const unknown = failures.find((audit) => audit.actorId === null);
    expect(unknown).toBeTruthy();
    expect(unknown.details).not.toHaveProperty('email');

    const serialized = JSON.stringify(failures);
    expect(serialized).not.toContain(PASSWORD);
    expect(serialized).not.toContain('wrong-password');
    expect(serialized).not.toContain('missing@example.com');
    expect(serialized).not.toContain(passwordHash);
  });

  it('validates the login body', async () => {
    const { app } = setup();

    const response = await request(app)
      .post('/auth/login')
      .send({ email: 'not-an-email', password: '' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'email' }),
        expect.objectContaining({ field: 'password' }),
      ]),
    );
  });

  it('requires a Bearer token for /auth/me and returns fresh venues', async () => {
    const { app } = setup();

    const missing = await request(app).get('/auth/me');
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('UNAUTHENTICATED');

    const session = await login(app);
    const response = await request(app)
      .get('/auth/me')
      .set('authorization', `Bearer ${session.body.accessToken}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      email: 'manager@example.com',
      role: 'manager',
    });
    expect(response.body).not.toHaveProperty('passwordHash');
    expect(response.body.venues.map((venue) => venue.name)).toEqual([
      'Alpha Arena',
      'Beta Hall',
    ]);
  });

  it('rotates a refresh token within the same family', async () => {
    const { app, state } = setup();

    const session = await login(app);
    const first = getRefreshCookie(session);

    const refreshed = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${first}`);

    expect(refreshed.status).toBe(200);
    expect(refreshed.body.user.email).toBe('manager@example.com');

    const second = getRefreshCookie(refreshed);
    expect(second).not.toBe(first);
    expect(state.refreshTokens).toHaveLength(2);

    const [oldRow, newRow] = state.refreshTokens;
    expect(oldRow.familyId).toBe(newRow.familyId);
    expect(oldRow.revokedAt).toBeInstanceOf(Date);
    expect(oldRow.replacedBy).toBe(newRow.id);
    expect(newRow.revokedAt).toBeNull();
  });

  it('revokes the family and bumps the token version on refresh reuse', async () => {
    const { app, state, manager } = setup();

    const session = await login(app);
    const first = getRefreshCookie(session);

    const refreshed = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${first}`);
    expect(refreshed.status).toBe(200);
    const second = getRefreshCookie(refreshed);

    const reused = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${first}`);
    expect(reused.status).toBe(401);
    expect(reused.body.error.code).toBe('INVALID_REFRESH_TOKEN');

    expect(state.refreshTokens.every((row) => row.revokedAt instanceof Date)).toBe(true);
    expect(manager.tokenVersion).toBe(1);
    expect(
      state.audits.some((audit) => audit.action === 'auth.refresh_reuse_detected'),
    ).toBe(true);

    const reusedAgain = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${first}`);
    expect(reusedAgain.status).toBe(401);
    expect(manager.tokenVersion).toBe(1);

    const rotatedAgain = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${second}`);
    expect(rotatedAgain.status).toBe(401);
  });

  it('logs out by revoking the current token and clearing the cookie', async () => {
    const { app, state } = setup();

    const session = await login(app);
    const cookie = getRefreshCookie(session);

    const response = await request(app)
      .post('/auth/logout')
      .set('Cookie', `refresh_token=${cookie}`);

    expect(response.status).toBe(204);
    expect(response.headers['set-cookie'].join(';')).toMatch(/refresh_token=;/);
    expect(state.refreshTokens[0].revokedAt).toBeInstanceOf(Date);

    const refreshed = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${cookie}`);
    expect(refreshed.status).toBe(401);
  });

  it('changes the password, revokes sessions, and invalidates the old access token', async () => {
    const { app, state, manager } = setup();

    const session = await login(app);
    const accessToken = session.body.accessToken;

    const changed = await request(app)
      .post('/auth/change-password')
      .set('authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    expect(changed.status).toBe(204);
    expect(changed.headers['set-cookie'].join(';')).toMatch(/refresh_token=;/);
    expect(manager.mustChangePassword).toBe(false);
    expect(manager.tokenVersion).toBe(1);
    expect(state.refreshTokens[0].revokedAt).toBeInstanceOf(Date);
    expect(
      state.audits.some((audit) => audit.action === 'auth.password_changed'),
    ).toBe(true);
    expect(JSON.stringify(state.audits)).not.toContain(NEW_PASSWORD);

    const stale = await request(app)
      .get('/auth/me')
      .set('authorization', `Bearer ${accessToken}`);
    expect(stale.status).toBe(401);

    const oldLogin = await login(app, 'manager@example.com', PASSWORD);
    expect(oldLogin.status).toBe(401);

    const newLogin = await login(app, 'manager@example.com', NEW_PASSWORD);
    expect(newLogin.status).toBe(200);
  });

  it('sends Cache-Control: no-store on auth responses', async () => {
    const { app } = setup();

    const session = await login(app);
    const cookie = getRefreshCookie(session);
    const accessToken = session.body.accessToken;

    const validation = await request(app)
      .post('/auth/login')
      .send({ email: 'not-an-email', password: '' });

    const unauthenticated = await request(app).get('/auth/me');

    const me = await request(app)
      .get('/auth/me')
      .set('authorization', `Bearer ${accessToken}`);

    const refreshed = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${cookie}`);
    const rotatedCookie = getRefreshCookie(refreshed);

    const loggedOut = await request(app)
      .post('/auth/logout')
      .set('Cookie', `refresh_token=${rotatedCookie}`);

    const changed = await request(app)
      .post('/auth/change-password')
      .set('authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    const responses = [
      [session, 200],
      [validation, 400],
      [unauthenticated, 401],
      [me, 200],
      [refreshed, 200],
      [loggedOut, 204],
      [changed, 204],
    ];

    for (const [response, status] of responses) {
      expect(response.status).toBe(status);
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });

  it('rate limits repeated login failures', async () => {
    const { app } = setup();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await login(app, 'manager@example.com', 'wrong-password');
      expect(response.status).toBe(401);
    }

    const blocked = await login(app, 'manager@example.com', 'wrong-password');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatchObject({
      code: 'RATE_LIMITED',
      message: 'Too many login attempts. Try again later.',
      details: { retryAfterSeconds: expect.any(Number) },
    });
    expect(blocked.headers['cache-control']).toBe('no-store');

    const retryAfter = Number(blocked.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBe(blocked.body.error.details.retryAfterSeconds);
  });
});
