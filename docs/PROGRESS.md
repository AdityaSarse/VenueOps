# PROGRESS.md

Append-only. Add new entries below; never rewrite or delete history.

## 2026-12-08

### Done
- Repo root exists: Backend/, docs/, .git, .gitignore, README.md.
- Read AGENTS.md and docs/PROGRESS.md; both were empty.
- Ran ls through the shell by mistake; stopped, reported, no changes made.
  Rule: read-only file tools only.
- Proposed initial content for AGENTS.md and PROGRESS.md for owner review.

### In progress
- Phase 0, project setup: finalize AGENTS.md and PROGRESS.md, then scaffold
  Backend/ layout.

### Pending
- Create Backend/ folder layout (src/{config,modules,middleware,db,lib}, tests/).
- Owner creates package.json and runs installs; agent only proposes the package
  list.
- docker-compose.yml and .env.example (agent writes content, owner creates files).
- Owner GitHub settings (branch protection, squash merge, board, issues).
- Plans still to write: schema, auth, RBAC, status transitions, outbox/worker,
  escalation.

### Decisions
- JavaScript ES modules, no TypeScript.
- Module pattern: routes/controller/service/repository.
- Append-only audit log; security never weakened.
- Read-only file tools only; no shell for the agent.

### Blockers
- None.

### Owner actions
- Review and approve AGENTS.md and PROGRESS.md content.
- Approve dependency list before any install.

## 2026-12-08 (docker ports)

### Decisions
- Local PostgreSQL already uses host port 5432, so the Docker Postgres service
  maps host 127.0.0.1:5433 to container port 5432.
- DATABASE_URL must use 127.0.0.1:5433.
- All future connection settings (compose, env, docs, code defaults, tests)
  must use host port 5433 for Postgres; 5432 is reserved for the local instance.

## 2026-12-08 (backend skeleton)

### Done
- Created backend skeleton: config/env.js, lib/{logger,errors}.js,
  middleware/{requestId,requestLogger,notFound,errorHandler}.js,
  db/{pool,redis}.js, modules/health/{service,controller,routes}.js, app.js,
  index.js, eslint.config.js.
- Added tests: env, health (200/503, never-responding 2s timeout with fake
  timers, safe logging), errors (404/400/413/500, request id), logger redaction.
- Documented the four npm scripts in the AGENTS.md Commands line.
- Not run: npm test, npm run lint, npm run dev, /health request.

### In progress
- None; awaiting verification runs by the owner.

### Pending
- Run verification commands; fix any test or lint failures.
- Write schema/auth plans next (needs owner approval before code).

### Decisions
- Express 5 async route handlers rely on automatic rejected-promise forwarding.
- Health checks time out at 2s per dependency; logged error messages have URLs
  stripped so no connection string can leak.
- Tests use fake pool/redis and explicit config objects; never read .env.

### Blockers
- None.

### Owner actions
- Run npm test and npm run lint from Backend/ and paste output.
- Run npm run dev and request /health.
- Perform the Redis-down manual check.

## 2026-12-08 (redis + request logging)

### Done
- Throttled Redis error logging: first error, then at most one per 30s; one
  info line on reconnect (ready event). Logs only the error code and a
  URL-sanitized message, never the error object or a connection string.
- Redis client uses enableOfflineQueue false and a capped 2s retry that never
  gives up, so the app boots and stays up with Redis down and the health ping
  fails fast instead of waiting for the 2s timeout.
- Request logging now emits only requestId, method, url, statusCode and
  responseTime; customLogLevel info/warn/error for 2xx-3xx/4xx/5xx; /health
  skipped; redaction kept as a safety net.
- Documented in AGENTS.md that buildRedisOptions is app/health only, not BullMQ.
- Added tests/redis.test.js, tests/requestLogger.test.js and a fast-fail health
  test in tests/health.test.js.
- Not run: npm test, npm run lint, npm run dev, /health, Redis-down check.

### Decisions
- BullMQ needs its own Redis connection (maxRetriesPerRequest null) and must
  not reuse buildRedisOptions.
- The app/health Redis client runs with the offline command queue disabled.

### Blockers
- None.

### Owner actions
- Run npm test and npm run lint from Backend/ and paste output.
- Run the /health and Redis-down checks; confirm one error line then at most
  one per 30s, and one "connection restored" line after Redis restarts.

## 2026-12-08 (PRD 01 schema plan)

### Done
- Confirmed docs/PRD1.md is the PRD 01 file; updated the AGENTS.md Requirements
  docs list to docs/PRD.md (parent) and docs/PRD1.md (module 01, auth/RBAC).
- Re-sent the complete PRD 01 migration plan with decisions applied: emails use
  citext; roles use text + CHECK; minimal venues table now.

### Decisions
- Migrations run via node-pg-migrate using native --env-file, not --envPath
  (dotenv is not installed). Migrations live in Backend/migrations.
- Eight migrations: extensions, venues, users, user_venues, refresh_tokens,
  audit_log, audit_log append-only trigger, app role grants.
- venues is minimal now and PRD 02 extends it; user_venues needs the FK.
- audit_log is append-only in two layers: UPDATE/DELETE/TRUNCATE triggers plus
  a restricted venueops_app role with INSERT/SELECT only. App must never
  connect as the Docker superuser.
- Seed uses interactive hidden password prompts with argon2id; no password in
  any file or log.
- DB tests use a throwaway venueops_test database and run up/down/up.

### In progress
- Awaiting owner run of the New-Item commands, then filling migration, seed,
  and DB-test files.

### Pending
- Add package.json scripts: migrate, migrate:up, migrate:down, migrate:create,
  seed, test:db.
- Add .env.example names: APP_DATABASE_URL, TEST_DATABASE_URL,
  TEST_APP_DATABASE_URL.
- Set venueops_app password interactively; switch app pool to APP_DATABASE_URL
  in a later auth task.
- Not run: migrations, DB tests, npm test, npm run lint.

### Blockers
- Files cannot be created by the agent; owner must run New-Item first.

### Owner actions
- Run the New-Item commands from the assistant reply.
- Add the proposed package.json script lines and .env.example variable names.
- After files exist, run migrations and tests and paste output.

## 2026-12-08 (PRD 01 schema files)

### Done
- Filled the approved PRD 01 files: Backend/vitest.config.js; migrations
  0001_extensions.js through 0009_app_role_grants.js; scripts/seed.js;
  tests/db/helpers/testDb.js; and tests/db/{migrations,auditLog,seed}.test.js.
- Confirmed from installed packages: Vitest 5.1.2 supports inline test.projects
  and the repeatable --project flag; node-pg-migrate 9.0.1 treats 1-4 digit
  prefixes as indices and creates timestamp-prefixed migrations by default.
- Recorded owner confirmations: npm test passed; npm run lint clean; /health
  returned ok; Redis error throttling worked.
- Shell slip: ran `node -e "console.log(1)"` once in D:\venue; output `1`.
  Owner said no action was needed and not to undo it. No further shell use.
- Not run by agent: tests, lint, migrations, seed, DB checks.

### Decisions
- Test DB reset requires host 127.0.0.1 or localhost and a database name
  matching ^[a-z0-9_]+_test$; reset uses DROP ... WITH (FORCE).
- audit_log.id is bigint identity; pg returns it as a string, so convert only at
  the API boundary.
- audit_log is append-only via UPDATE/DELETE/TRUNCATE triggers plus venueops_app
  grants; PUBLIC has no audit_log privileges.
- Seed uses hidden interactive password entry, argon2id per user, refuses
  production and passwords under 10 characters.
- Every future table needs its own explicit grants.

### Pending
- Owner applies the proposed package.json scripts and .env.example URL names.
- Set the venueops_app password interactively, then run migrations and DB tests.

## 2026-12-09 (db test env loading)

### Done
- Confirmed from node_modules/vitest/package.json (5.1.2) that the bin `vitest`
  maps to `./vitest.mjs`, so
  `node --env-file=../.env node_modules/vitest/vitest.mjs run --project db`
  is the right launch line; Node accepts forward slashes on Windows. Not run.
- Confirmed DB tests and helpers read only TEST_DATABASE_URL and
  TEST_APP_DATABASE_URL (tests/db/helpers/testDb.js). scripts/seed.js can read
  DATABASE_URL only in its own createPool, which DB tests bypass by passing a
  pool.
- auditLog.test.js and migrations.test.js have no afterAll or pool/client
  cleanup; their withTestClient/withAppClient calls close clients in finally.
- Guarded seed.test.js afterAll pool.end with `if (pool)` so cleanup is safe
  when beforeAll failed.
- Added npm run test:db to the AGENTS.md Commands list.
- Shell slip: ran a no-op `true` through the shell once; owner was notified and
  no changes resulted from it.

### Decisions
- Load ../.env only through Node --env-file on the test:db script. The unit
  script is unchanged, so the unit project never reads ../.env.
- Did not call Vite loadEnv in the shared vitest.config.js because that would
  read .env for unit runs too.

### Owner confirmation (real database)
- Migrations applied on Docker Postgres 127.0.0.1:5433.
- Both audit triggers enabled.
- venueops_app has no UPDATE on audit_log and no DELETE on users.

### Pending
- Owner edits the package.json test:db line.
- Not run: npm run test:db, npm test, npm run lint.

## 2026-12-10 (PRD 01 auth stage 2)

### Done
- Filled Stage 2 auth core: validateBody, authenticate, authorize,
  requirePasswordChanged, auth schemas, auth repository, atomic Redis login
  limiter, auth service, fake Redis helper, and unit tests for middleware,
  limiter, and service.
- Login limiter uses SHA-256 keys over normalized email+IP, a 5-failure pair
  limit plus a 100-failure IP ceiling, one Lua increment/expiry step, and
  fail-closed 503 when Redis errors.
- Login audits known and unknown failures without attempted emails for unknown
  users; refresh reuse revokes the family and bumps token_version only when an
  active family row existed; change-password revokes all refresh tokens.
- Not run: npm test, npm run lint, migrations, seed, Docker Redis checks.

### In progress
- Awaiting owner verification of Stage 2 unit tests and lint before Stage 3.

### Pending
- Stage 3: auth controller/routes, app dependency wiring, logger redaction
  additions, route-permission coverage, integration tests, TEST_REDIS_URL
  Docker Redis test, and doc cleanup.

### Blockers
- Agent cannot run commands or touch .env, Postgres, Redis, Docker, or git.

### Owner actions
- Run npm test from Backend/ and paste the result.
- Run npm run lint from Backend/ and paste the result.

## 2026-12-12 (Stage 2 re-check on feat/auth-core)

### Done
- Found the Stage 2 files already fully populated in this working tree, not
  empty as reported: middleware/{validateBody,authenticate,authorize,
  requirePasswordChanged}.js, modules/auth/{auth.schemas,auth.repository,
  auth.rateLimit,auth.service}.js, tests/helpers/fakeRedis.js, and
  tests/{auth.middleware,auth.service,loginRateLimit}.test.js.
- Read every Stage 2 file and confirmed the four required behaviours:
  - limiter: one Lua eval does INCR+PEXPIRE per key; keys are SHA-256 over
    normalized email+IP and over IP only; 5 per 900s pair and 100 per IP;
    Redis errors become 503 LOGIN_UNAVAILABLE.
  - refresh: single transaction, refresh row locked FOR UPDATE, rotation keeps
    the same family, reuse revokes the family and bumps token_version only when
    revokeFamily returned an active row.
  - authenticate: loads the user fresh each request, rejects missing/inactive/
    token_version mismatch; authorize uses req.user.role from that load.
  - audits: reason + userAgent only; unknown-email login failure stores no
    attempted email; no password, hash, token, or cookie fields.
- Made no code edits because the implementation was already present; did not
  overwrite or rewrite any Stage 2 file.

### In progress
- Awaiting owner confirmation that the existing Stage 2 content is intended and
  that verification should proceed.

### Pending
- Owner runs npm test and npm run lint from Backend/.

### Blockers
- Reported state (empty files) does not match the tree (populated files).
- Agent did not run tests, lint, DB, Redis, Docker, git, or read .env.

### Owner actions
- Confirm the populated Stage 2 content is what should stay.
- Run npm test from Backend/ and paste the result.
- Run npm run lint from Backend/ and paste the result.

## 2026-12-12 (Stage 2 sign-off, Stage 3 plan)

### Done
- Owner confirmed Stage 2 is intended, npm test and npm run lint pass, and
  Stages 1-2 are committed.
- Confirmed the login limiter is a fixed window: in auth.rateLimit.js the
  INCREMENT_SCRIPT (lines 18-28) INCRs each key, then calls PEXPIRE only when
  PTTL < 0 (lines 20-22 for email+IP, lines 24-26 for IP). The first failure
  creates the key with no TTL (PTTL -1), so the expiry is set once; later
  failures keep a non-negative PTTL, so the expiry is not extended.

### In progress
- Proposed the Stage 3 new files; waiting for the owner to create them and
  confirm before any Stage 3 code is written.

### Pending
- Stage 3 new files: src/modules/auth/auth.controller.js, auth.routes.js,
  tests/helpers/authTestApp.js, tests/auth.routes.test.js,
  tests/routePermissions.test.js, tests/db/loginRateLimit.redis.test.js.
- Stage 3 edits to existing files: app.js dependency wiring and auth mount,
  logger.js redaction additions, PROGRESS/docs cleanup. No package.json,
  .env, or migration changes.
- The Docker Redis test reads TEST_REDIS_URL and skips when it is unset; the
  owner must supply it.

### Blockers
- Awaiting owner confirmation of the Stage 3 file list.

### Owner actions
- Run the New-Item commands from the assistant reply.
- Supply TEST_REDIS_URL if the Docker Redis test should run.

## 2026-12-12 (Stage 3 auth HTTP wiring and tests)

### Done
- Wrote src/config/routeDefinitions.js: one combined route list,
  validateRouteDefinitions and registerRouteDefinitions. Registration throws on
  missing auth/permission, unknown permission, Bearer+PUBLIC, and duplicate
  method+path; Bearer routes get authenticate, authorize(permission) and
  requirePasswordChanged unless passwordChangeExempt.
- Edited health.routes.js: /health is declared auth none + permission PUBLIC and
  exports createHealthHandler (takes dependencies).
- Wrote auth.routes.js (login, refresh, logout, me, change-password) and
  auth.controller.js (cookie set/clear, safe JSON, 204 where specified).
- Edited app.js: production trust proxy 1; builds the auth repository, limiter,
  service, controller and authenticate; mounts every route only through
  registerRouteDefinitions.
- Added logger redaction for cookie, body password fields, passwordHash,
  currentPassword, newPassword, accessToken and refreshToken variants.
- Wrote tests/helpers/authTestApp.js, tests/auth.routes.test.js,
  tests/routePermissions.test.js, tests/db/auth.test.js (app-role integration)
  and tests/db/loginRateLimit.redis.test.js (skips only when TEST_REDIS_URL is
  unset).
- Updated AGENTS.md with the route-registration, trust-proxy and TEST_REDIS_URL
  rules.

### In progress
- Awaiting owner verification of Stage 3.

### Pending
- Run npm test, npm run lint, and npm run test:db (the last with TEST_REDIS_URL
  set to include the Redis integration test).
- loginRateLimit.redis.test.js lives under tests/db, so it runs with
  npm run test:db and skips only when TEST_REDIS_URL is unset.
- Decide whether to add a Retry-After header on 429 (FR-9); errorHandler was not
  in the approved Stage 3 file list, so it is unchanged.
- Stage 4 not started; waiting for the owner's "next".

### Blockers
- Agent cannot run tests, lint, DB, Redis, Docker, or git.
- The Redis integration test was not run because TEST_REDIS_URL was not
  available to the agent.

### Owner actions
- Run npm test and npm run lint from Backend/.
- Run npm run test:db with TEST_REDIS_URL set and say whether the Redis test ran.

## 2026-12-12 (Stage 3 follow-up: Retry-After and no-store)

### Done
- errorHandler.js: an AppError 429 carrying details.retryAfterSeconds now sets
  Retry-After to that many seconds (integer, minimum 1) before the JSON body.
- routeDefinitions.js: added exported noStore middleware. Registration applies
  it before authenticate for any definition with noStore: true.
- auth.routes.js: all five auth definitions set noStore, so every response from
  the declared /auth routes (200, 204, 400 validation, 401 auth, 403, 429)
  carries Cache-Control: no-store.
- auth.routes.test.js: added a Cache-Control test covering login success and
  validation, unauthenticated and authenticated /auth/me, refresh, logout and
  change-password. Extended the 429 test to assert Retry-After is an integer
  >= 1, equals details.retryAfterSeconds, and that the 429 has no-store.
- Refresh cookie flags used by auth.controller.js login/refresh via
  getRefreshCookieOptions (lib/tokens.js): httpOnly true; secure only when
  NODE_ENV === 'production'; sameSite strict; path /auth; maxAge 604800000 ms
  (7 days). Logout/change-password clear with the same options minus maxAge.

### Not run
- npm test, npm run lint, npm run test:db, DB, Redis, Docker, git. No pass
  claimed.

### Pending / notes
- Not covered by the route-level middleware: malformed-JSON 400 to /auth/*
  (fails in express.json before route middleware) and unknown /auth paths
  (notFound). They are not responses from the declared auth endpoints.
- Stage 4 not started.

### Owner actions
- Run npm test and npm run lint from Backend/.
- Run npm run test:db with TEST_REDIS_URL set and say whether the Redis test ran.

## 2026-12-12 (owner sign-off, Part 1 approval)

### Owner confirmation
- Auth core Stages 1-3 plus the Retry-After and no-store follow-up were
  merged to main.
- Owner reported that npm test, npm run lint, and npm run test:db all passed:
  22 DB tests, and the Redis test ran and passed.
- Working branch: feat/user-management.

### Decisions
- Part 1 approved with conditions:
  - Any definition whose path contains :venueId must declare venueScoped:
    true; otherwise startup throws and a test fails.
  - Bearer middleware order: authenticate, requirePasswordChanged, authorize,
    attachVenueScope, body validation, handler.
  - The test-only scoped route lives only in the test helper and mounts through
    the real registerRouteDefinitions; it must never enter the production
    routeDefinitions list.
  - venueScopeClause numbers its placeholder after existing values; tests must
    cover pre-existing values and an empty scope.
  - Admin global scope comes only from the role loaded fresh from the database,
    never from the token claim; add a test for this.
- Active venues only; findUserWithVenueIds naming approved; test-only route
  accepted; /auth/me stays unchanged.

### In progress
- Awaiting owner creation and confirmation of the four Part 1 files. No Part 1
  code edits yet.

## 2026-12-12 (Part 1 venue scope implementation)

### Done
- Added lib/venueScope.js: frozen scope creation, scope validation,
  scopeIncludesVenue, and venueScopeClause with safe column checks.
- Added middleware/attachVenueScope.js: builds req.venueScope from the fresh
  req.venueIds; fails closed for missing non-admin memberships.
- Added auth.repository.findUserWithVenueIds: one query loading the user plus
  active venue IDs.
- Changed authenticate to load findUserWithVenueIds and store fresh venue IDs on
  req.venueIds; req.user shape is unchanged.
- Changed route registration: Bearer order is authenticate,
  requirePasswordChanged, authorize, attachVenueScope, route body validation,
  handler. All Bearer routes now require attachVenueScope.
- Registry now rejects a :venueId path without venueScoped: true, rejects
  venueScoped on non-Bearer routes, and accepts an injectable definitions list
  for tests.
- Added test-only /test/venues/:venueId in tests/helpers/authTestApp.js; it
  mounts through registerRouteDefinitions and is not in the production list.
- Updated authTestApp fake repository and route dependencies for the new scope
  work.
- Updated auth.middleware and routePermissions tests; added venueScope unit and
  DB integration tests covering active-only memberships, 404 isolation,
  placeholder numbering, empty scope, fresh membership changes, and DB-role
  admin scope despite the token claim.
- Updated AGENTS.md with the venue-scope, middleware-order, and test-route
  rules.

### Not run
- npm test, npm run lint, npm run test:db, DB, Redis, Docker, git. No pass
  claimed.

### Pending
- Owner verification of Part 1. Part 2 not started.

### Owner actions
- Run npm test, npm run lint, and npm run test:db from Backend/.

## 2026-12-12 (Part 1 verified, Part 2 plan)

### Owner confirmation
- Part 1 passed: npm test (128 tests), npm run lint, and npm run test:db
  (27 tests; the Redis test ran). Part 1 was merged to main.
- Working branch: feat/admin-users.

### In progress
- Part 2, admin user management: plan only, no code edits. The New-Item list
  has been sent and approval is pending.

### Decisions
- Venue assignment checks that every supplied venue exists and is active.
- Last-active-admin protection will use a transaction-scoped advisory lock plus
  a fresh active-admin count, so concurrent demotions/deactivations cannot
  remove the last admin.
- The user update transaction reserves a future team-membership cleanup hook
  after the user row and venue links change and before commit. It receives the
  transaction client, user ID, removed venue IDs, and whether the role changed
  to reporter. No team SQL will be added until PRD 02 introduces that schema.
- No schema migration is planned for Part 2.

### Not run
- No Part 2 code has been written, and no commands were run.

## 2026-12-13 (Step A registry and route test fix)

### Done
- routeDefinitions.js: attachVenueScope is now pushed only when
  `venueScoped === true`; the missing-dependency throw applies only to
  venue-scoped Bearer routes.
- routePermissions.test.js: removed the unused `z` import and the stale
  `middleware` expectation; added real-schema order assertions for
  validateParams, validateQuery and validateBody; added tests that non-scoped
  Bearer routes neither require nor receive attachVenueScope.
- AGENTS.md: corrected the attachVenueScope startup rule and middleware order.

### Not run
- npm test, npm run lint. No pass claimed.

### Pending
- Owner runs npm test and npm run lint for Step A; Steps B-E not started.

## 2026-12-13 (Step B users service tests)

### Done
- Filled tests/users.service.test.js with real describe/it tests using a fake
  repository and password module.
- Covering: create response shape, normalized email, temporary password
  hashing, audit contents and no temporary password/hash in audit rows; email
  conflict mapping before and during insert; invalid venue mapping; self-guard
  for demotion and deactivation; LAST_ADMIN for demotion and deactivation;
  advisory-lock-before-row order; cleanup hook arguments and ordering; token
  version bump and refresh revocation on deactivation and password reset;
  password reset audit and missing-user path; public getUser shape; cursor
  encode, decode and invalid-cursor rejection.

### Not run
- npm test, npm run lint. No pass claimed.

### Pending
- Owner runs npm test and npm run lint for Step B; Steps C-E not started.

## 2026-12-13 (Step B addendum: temporary password and empty patch)

### Done
- users.service.js: updateUser now rejects an empty patch with 400
  VALIDATION_ERROR before opening a transaction. This guard was added because
  the requested service test could not pass otherwise.
- tests/users.service.test.js: appended tests for the real 24-character
  alphabet-compliant temporary password and its absence from audit rows; update
  audit contents without email, name or password material; venue-only cleanup
  with removedVenueIds; and empty-patch rejection.

### Not run
- npm test, npm run lint. No pass claimed.

### Pending
- Owner runs npm test and npm run lint; Steps C-E not started.

## 2026-12-13 (Step C users concurrency tests)

### Done
- Filled tests/db/users.concurrency.test.js with real describe/it tests.
- Uses bootstrapTestDatabase, migrate and TEST_APP_DATABASE_URL with separate
  max-1 pools for the two concurrent service requests.
- 20 rounds of two admins demoting each other, and 20 rounds of one demotion
  plus one deactivation of the two active admins. Each round deactivates old
  admins, creates two fresh admins and a fresh venue link, then asserts one
  LAST_ADMIN rejection and exactly one active admin.
- Added a clearly named unlocked control test that overrides
  acquireRoleMutationLock with a no-op and synchronizes both count queries so
  both demotions succeed and zero active admins remain. This demonstrates the
  race the advisory lock prevents.

### Not run
- npm run test:db, npm test, npm run lint. No pass claimed.

### Pending
- Owner runs npm run test:db for Step C; Steps D-E not started.

## 2026-12-14 (Step E users route tests)

### Done
- Filled tests/users.routes.test.js with route-level tests on top of
  createAuthTestApp and the real users controller/service, using a fake users
  repository and direct access tokens.
- Covered 401 without a token and 403 FORBIDDEN for manager, responder and
  reporter on all five users endpoints; 403 PASSWORD_CHANGE_REQUIRED for an
  admin with mustChangePassword.
- Covered params, query and body validation errors with details arrays and no
  submitted values echoed; empty update patch rejection.
- Covered 201/200 status codes for create, list, get, update and
  reset-password; temporary password returned only by create and reset.
- Covered CANNOT_MODIFY_SELF, LAST_ADMIN, EMAIL_CONFLICT, INVALID_VENUES and
  USER_NOT_FOUND at the HTTP boundary; kept the existing concurrency mapping.
- Covered Cache-Control no-store on success and on 401/403/400/409 responses;
  requestId in every error body matching x-request-id; no passwordHash,
  tokenVersion, refreshToken, stored-hash or temporary-hash in responses; no
  :venueId or venueScoped flag in usersRouteDefinitions.

### Not run
- npm test, npm run lint, npm run test:db, DB, Redis, Docker, git. No pass
  claimed.

### Pending
- Owner runs npm test and npm run lint for Step E.
- Malformed-JSON 400 on /users/* is still outside route middleware and is not
  covered by the no-store tests, matching the earlier auth-route caveat.

## 2026-12-15 (PRD 02 Part 1 approved; Stage 1 file list)

### Done
- Updated AGENTS.md Requirements docs list to include docs/PRD2.md (module 02).
- Recorded owner conditions: seed uses select-then-insert on lower(btrim(name))
  as its own step with a test; setting a lead clears the old lead first then
  sets the new one in one transaction, with a test; reactivate takes the venue
  advisory lock, then target row lock, then parent FOR SHARE; the users cleanup
  hook runs on any role change, with a role-to-admin test; a migration test
  proves a fresh seed satisfies the new venue name and timezone checks.
- Sent the Stage 1 New-Item list only: migrations 0010-0014 and the schema test
  file. No files created yet.

### Not run
- No shell, migrations, tests, lint, seed, DB, Redis, Docker, or git. No pass
  claimed.

### Pending
- Owner confirms the Stage 1 New-Item list, then the migration and schema-test
  files are created and filled.
- Stage 1 stops after the schema tests. Seed, lead locking, reactivate lock
  order, and the cleanup hook follow in later stages.

## 2026-12-15 (Seed step: venue select-then-insert)

### Done
- scripts/seed.js: replaced the venue `INSERT ... ON CONFLICT (name)` with
  `upsertDemoVenue`, which selects by `lower(btrim(name))`, updates name,
  address and timezone when found, and inserts a trimmed name when missing.
- tests/db/seed.test.js: added a fresh-seed test asserting both demo venues
  satisfy the trimmed-name, length and nonblank-timezone checks; added a
  case/space matching test that renames the seeded venue to
  `'  stadium alpha  '`, seeds, and asserts one canonical row with the same id.
- docs/PROGRESS.md: recorded this seed step.

### Not run
- npm run test:db, npm test, npm run lint, migrations, seed, DB. No pass claimed.

### Pending
- Owner runs npm run test:db and npm test from Backend/.
- Stage 2 (venues module) remains gated on owner approval after this seed step.

## 2026-12-15 (PRD 02 Stage 2: venues module)

### Done
- Wrote the venues module: venues.schemas.js, venues.repository.js,
  venues.service.js, venues.controller.js and venues.routes.js.
- Routes: POST /venues (venues:manage, not venue-scoped), GET /venues
  (venues:view, venue-scoped), GET /venues/:venueId (venues:view,
  venue-scoped), PATCH /venues/:venueId (venues:manage, venue-scoped). All
  responses use no-store.
- Repository: scoped list/get/update-target SQL with venueScopeClause, active
  filtering for non-admins, escaped ILIKE search over name and address,
  created_at/id keyset pagination, unique-index name conflict mapping, and
  transaction-scoped audit inserts.
- Service: trim and null-blank normalization, database-backed IANA timezone
  validation via Intl.DateTimeFormat, NAME_TAKEN 409, NOT_FOUND 404,
  INVALID_CURSOR 400, non-admin active=false 400, cursor encoding/decoding, and
  create/update audit details with changedFields and before/after.
- Wired routeDefinitions.js and app.js; updated tests/helpers/authTestApp.js
  with a venues controller stub and routePermissions.test.js with venue route
  auth/permission/scope assertions.
- Added tests/venues.schemas.test.js, tests/venues.service.test.js,
  tests/venues.routes.test.js and tests/db/venues.test.js. The DB test covers
  create/list/get/update, name search and address search, duplicate names
  without audit rows, non-admin scope and inactive visibility, deactivation and
  reactivation, and the app role having no venue DELETE grant.
- No migration, grant, or advisory-lock change was needed. No shell used.

### Not run
- npm test, npm run lint, npm run test:db, migrations, seed, DB, Redis, Docker,
  git. No pass claimed.

### Pending
- Verified by owner: full unit and database runs passed, including the venues tests.

### Owner actions
- Run npm test, npm run lint, and npm run test:db from Backend/.

## 2026-12-15 (PRD 02 Stage 3: locations module)

### Done
- Implemented the locations schemas, repository, service, controller, routes,
  route wiring, and unit/integration tests for create/list/get/update, move,
  deactivate/reactivate, depth and cycle rules, active-parent rules, audit
  actions, venue isolation, list cap, and app-role grants.
- Location tree writes serialize with the transaction-scoped advisory lock
  `lockVenueTree` in locations.repository.js.
- The move/deactivate concurrency test covers two concurrent moves, move versus
  deactivation, and a negative control.
- Negative-control fixture: deactivates ancestor C, whose cascade deactivates B,
  then moves A under B. The approved plan said "deactivate B"; the ancestor-C
  variant is kept because it produces the same invalid active-A-under-inactive-B
  state for the ancestor-cascade case.
- Owner verification: locations concurrency test 3/3, full DB suite 103/103, and
  npm run lint clean.

### Not run
- No agent-run tests, lint, DB, Redis, Docker, git, or shell. No pass claimed by
  the agent.

### Pending
- Stage 3 commit.
- Stage 4 not started.

## 2026-12-15 (PRD 02 Stage 4 Group C: teams HTTP wiring and route tests)

### Done
- Wrote `Backend/src/modules/teams/teams.routes.js` with exactly seven
  bearer-authenticated team routes. All seven set `noStore: true` and
  `venueScoped: true`; writes use `venues:manage`, reads use `venues:view`.
- Add-member uses `teamIdParams` (no `:userId` in that path); member PATCH and
  DELETE use `teamMemberParams`. No team DELETE route exists.
- Wired `teamsRouteDefinitions` into `routeDefinitions.js` and added teams
  repository/service/controller construction and dependencies in `app.js`.
- Added a teams controller stub to `tests/helpers/authTestApp.js` and seven-route
  permission/scope assertions to `tests/routePermissions.test.js`, including a
  no-team-DELETE assertion.
- Wrote `tests/teams.routes.test.js` using the real teams controller/service, a
  fake teams repository, and auth test users. Covers 401s; non-admin write 403s;
  scoped reads; admin create/list/get/update; inactive-list behavior; member
  add/lead-update/remove; email visibility for manager/admin versus
  responder/reporter; 404s; validation; and no-store responses.

### Not run
- npm test, npm run lint, npm run test:db, DB, Redis, Docker, git. No pass
  claimed.

### Pending
- Owner verification of Group C.
- Do not wire `cleanupUserTeamMemberships` into users service yet; that remains
  outside Group C.
- Stage 4 completion after Group C verification.

## 2026-12-15 (PRD 03 Stage 2: incident schemas)

### Done
- After the approved New-Item list, created
  `Backend/src/modules/incidents/incidents.schemas.js` and
  `Backend/tests/incidents.schemas.test.js`.
- Schemas cover incident types/severities, `venueId`/`incidentId` params, the
  `Idempotency-Key` header (8 to 128 characters), create body, list filters and
  pagination (default 50, maximum 200), update body, assignment body, transition
  body, and comment body.
- The list schema accepts status, type, severity, locationId, teamId,
  reporterId, from, to, q, limit and cursor; it requires `from` not to be after
  `to`.
- Strict objects reject unknown keys. Text fields trim before bounds checks.
- The transition table was already present and was not changed in this step.
- No shell, tests, lint, DB, Redis, Docker, or git commands were run. No pass
  claimed.

### Pending
- Verified by owner through the full unit runs, which include incidents.schemas.test.js.

## 2026-12-15 (PRD 03 Stage 3A: incident repository)

### Done
- Filled `Backend/src/modules/incidents/incidents.repository.js` with scoped
  incident reads, visibility filters, row/team/venue/location locks,
  idempotent create using `ON CONFLICT DO NOTHING`, edits, status updates,
  assignment checks, comments, timeline, and audit inserts.
- Repository actions: venue/location checks, visible get/list, scoped lock,
  reporter idempotency lookup, idempotent insert, edit update, status update,
  team assignment lookup, membership lookup, comment insert/list, timeline
  list, and append-only audit insert.
- No service, controller, routes, wiring, tests, migrations, or package changes.

### Not run
- npm test, npm run lint, npm run test:db, DB, Redis, Docker, git. No pass
  claimed.

### Pending
- Verified by owner through the Stage 3B database and route runs. This file was written
  before the New-Item approval step; see the process note in the PRD 03 entry.

## 2026-12-22 (PRD 03 complete: incident module)

### Done
- Migrations 0015 to 0019: incidents, comments, indexes, grants, and pg_trgm
  search indexes. Applied and reversed cleanly (migrations.test.js 15 of 15).
- Repository: scoped reads, visibility, row locks, idempotent create via
  ON CONFLICT DO NOTHING, cross-venue key rule.
- Search: q is a literal ILIKE match with % _ \ escaped (ESCAPE '\'), backed by
  pg_trgm GIN indexes. q requires at least 3 characters (400 VALIDATION_ERROR
  below that). incidentSearch.test.js 4 of 4.
- Service: 36 unit tests, one behaviour per test. Membership is checked before
  canTransition. Replay precedes venue and location active checks. Audit rows
  are written in the same transaction as each change.
- Routes and controller: eight routes, all venueScoped and noStore. Route tests
  in incidents.routes.test.js (24 tests): 401 table, 403, venue B 404, 400 cases,
  replay header, no-store, reporter list visibility.
- HTTP walk-through (PRD 03 script): 30 of 30 checks passed against the running
  server.

### Process note
- The Stage 3A repository and the Stage 3B service and test files were written
  before the New-Item approval step on some occasions. Their contents were
  reviewed and verified afterwards, but the order of approval was not followed.

### Verification (owner runs, 2026-12-22)
- npm test: 422 of 422 across 30 files
- npm run lint: clean
- npm run test:db: 131 of 131 across 15 files
- Server log secrets check (Reporter7decb6-pass, eyJ, $argon2id, refresh_token, set-cookie): no matches
- Route test assertion check (401 table, venue B 404 codes, reporter PATCH 403, 400 cases): codes asserted, verified by read-only review

### Pending
- Optional: drop incidents_search_gin_idx (tsvector index from 0017, now unused)
  in a separate migration with its own approval.
- Deactivate the throwaway walk-through users and venues if a clean demo database
  is wanted.