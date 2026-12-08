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
