# AGENTS.md

## Purpose
VenueOps: venue and incident management for large venues. Staff report incidents
(fire, medical, security, equipment failure, maintenance); the right team is
alerted in real time; incidents follow a controlled lifecycle; unacknowledged
incidents escalate; every change goes to an append-only audit log. Managers see
analytics. Users only see data for venues they belong to.
Roles: admin, manager, responder, reporter.
Status lifecycle: Reported, Assigned, In Progress, Resolved, Closed, Cancelled.
Modules: auth and RBAC, venues and locations, incident reporting, assignment and
escalation, status lifecycle, real-time notifications with outbox, audit logs,
analytics, search and pagination.

## Stack
JavaScript ES modules ("type": "module"), no TypeScript. Node.js, Express,
PostgreSQL, Redis, zod, pino, vitest, supertest. Frontend (React, JS) later.
Owner works on Windows with PowerShell.

## Folder structure
Repo root: Backend/, docs/, later Frontend/, .github/, docker-compose.yml,
.env.example.
Backend/src: config/, modules/, middleware/, db/, lib/, worker.js.
Backend/tests/.
Each module: routes, controller (HTTP only), service (business rules),
repository (SQL only).

## Module pattern
routes -> controller -> service -> repository.
Controller handles HTTP only. Service holds business rules. Repository holds SQL
only. Validate with zod at the boundary. Never skip auth, RBAC, validation,
rate limiting, or the append-only audit log.

## Commands (PowerShell)
Run from Backend/. Never invent commands; record exact scripts only after the
owner confirms them.
npm run dev
npm start
npm test
npm run test:db
npm run lint

## Route registration
- Every HTTP route is declared in `src/config/routeDefinitions.js`; `createApp`
  mounts routes only through `registerRouteDefinitions`.
- Each definition declares `auth` (`none` or `bearer`) and a `permission` from
  `src/config/permissions.js`. Bearer routes cannot be `PUBLIC`.
- Startup throws on a missing auth or permission, an unknown permission, a
  Bearer route declared `PUBLIC`, a duplicate method and path, a `:venueId`
  route without `venueScoped: true`, or a `venueScoped: true` route without
  `attachVenueScope`.
- Bearer middleware order is authenticate, requirePasswordChanged, authorize,
  then attachVenueScope only when `venueScoped: true`, then params validation,
  query validation, body validation, handler.
- `attachVenueScope` sets `req.venueScope` from the user loaded fresh from the
  database. Admin scope is global only when the database role is admin; never
  trust the token role claim.
- Venue-owned repository functions must require the scope, call
  `assertVenueScope`, filter with `venueScopeClause`, and map missing or
  out-of-scope resources to 404, never 403.
- Test-only scoped routes stay in test helpers and mount through
  `registerRouteDefinitions`; never add them to the production route list.
- Production sets Express `trust proxy` to 1 so `req.ip` is the client address.
- `TEST_REDIS_URL` enables the Docker Redis integration test; it skips only when
  the variable is unset.

## Conventions
- ES modules, no TypeScript; JSDoc types allowed.
- No explanatory comments unless requested.
- Keep modules split: routes/controller/service/repository.
- Validate inputs with zod at HTTP boundary.
- Log with pino; never log or expose passwords or tokens.
- Secrets/env vars only by name; never read, print, or write .env.
- Audit log is append-only; never weaken security.
- The admin user update transaction reserves a future team-membership cleanup
  hook after the user row and venue links change and before commit. It receives
  the transaction client, user ID, removed venue IDs, and whether the role
  changed to reporter. Do not add team SQL until PRD 02 introduces that schema.
- `src/db/redis.js` `buildRedisOptions` is for the app/health client only.
  BullMQ needs its own connection (`maxRetriesPerRequest: null`) and must not
  reuse these options.

## Rules summary
- Read files and edit existing file contents only for approved tasks; create or
  update only AGENTS.md and docs/PROGRESS.md.
- Inspect files only with the read-only file tools, never the shell, not even ls
  or dir. If a listing is impossible with them, ask the owner to run the command
  and paste the output.
- Do not create, rename, move, or delete any file or folder except AGENTS.md and
  docs/PROGRESS.md. For any other file, give the owner the PowerShell New-Item
  command, wait for confirmation, then fill the file by editing.
- Never overwrite package.json; propose specific line changes only.
- Never edit anything in docs/ other than PROGRESS.md without approval.
- Never run commands, touch the DB, use git/GitHub, touch cloud/CI/Docker/Nginx/
  secrets, add deps, or call the network. Give PowerShell commands (one per line,
  never chained) for the owner to run.
- Plan and wait for approval on: schema, auth, RBAC, status transitions,
  outbox/notification worker, escalation.
- One task at a time; stop and ask if anything is unclear.
- Never claim code works; say "not run" and list what to run.
- If a rule is broken, stop immediately, tell the owner exactly what happened,
  and wait; do not try to undo it.

## Requirements
PRD files: docs/PRD.md (parent), docs/PRD1.md (module 01, auth/RBAC), and
docs/PRD2.md (module 02, venues, locations and teams).
Never assume requirements; ask the owner.

## Session routine
Start by reading AGENTS.md, then docs/PROGRESS.md, then the relevant PRD section;
resume any unfinished work first; confirm the plan in two lines.
End by updating docs/PROGRESS.md with what changed, what is unfinished, and the
exact next step, even if the session ends early.

## Current phase
Phase 0, project setup.
