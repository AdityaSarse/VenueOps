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
