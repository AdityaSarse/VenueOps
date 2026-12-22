# VenueOps PRD 04: Assignment, Escalation and Outbox

Author: Aditya Sarse | Module 4 of 9 | Version 1.0 | Depends on: PRD 01, PRD 02, PRD 03

## 1. Purpose

PRD 03 lets a manager assign an incident by hand. This module makes assignment automatic and time-bound. Each incident type has a default team per venue, so a new incident is routed without a person acting. Assigned teams must acknowledge incidents within a severity-based window. Unacknowledged or unresolved incidents escalate. Every routing and escalation event is written to an outbox in the same transaction as the change, so delivery can be retried without losing or duplicating state changes.

## 2. Scope

**In scope**

- Routing rules: a default team per venue and incident type
- Automatic assignment on creation, with manual assignment taking precedence
- Acknowledgement by the assigned team, which stops the escalation clock
- Escalation timers per severity, with fixed defaults
- An outbox table written in the same transaction as each routing, acknowledgement and escalation change
- An outbox worker that delivers events at least once, with idempotent consumers
- An escalation worker that polls for overdue incidents

**Out of scope**

- Notifications to users, email, SMS, and real-time push (PRD 06). PRD 04 writes outbox rows and proves they are written atomically; it does not prove anyone receives a message.
- Per-venue configurable timers (deferred; defaults are stored in code)
- Attachments, AI routing, on-call rotas

## 3. Roles and permissions

| Action | Admin | Manager | Responder | Reporter |
| --- | --- | --- | --- | --- |
| Manage routing rules | Yes | Yes | No | No |
| View routing rules | Yes | Yes | No | No |
| Acknowledge an assigned incident | Yes | Yes | Own team only | No |
| View escalation history | Yes | Yes | Own team only | No |
| Read outbox (ops endpoint) | Yes | No | No | No |

New permissions: `routing:manage`, `routing:view`, `incidents:acknowledge`, `escalations:view`, `outbox:view`. Row-level rules stay in the service. Existing `incidents:acknowledge` is reused where present; check the matrix in `permissions.js` before adding.

## 4. Data model

**venue\_incident\_routes**

| Column | Type and rules |
| --- | --- |
| id | uuid primary key |
| venue\_id | uuid, not null, FK venues |
| incident\_type | text, CHECK in the five PRD 03 types |
| team\_id | uuid, not null, composite FK (venue\_id, id) to teams |
| created\_at, updated\_at | timestamptz; updated\_at uses the shared trigger |

Unique (venue\_id, incident\_type). A team with is\_active = false cannot be a routing target; the service checks this on write, and the routing step skips inactive targets (see section 5).

**incidents (additions)**

- `due_at` timestamptz, nullable: the acknowledgement deadline, set on creation from severity.
- `acknowledged_at` timestamptz, nullable.
- `acknowledged_by` uuid, nullable, FK users.
- `escalation_level` integer, not null, default 0, CHECK between 0 and 2.
- `routed_by` text, nullable, CHECK in (‘rule’, ‘manual’): records whether the current assignment came from routing or a manager.

Index (status, due\_at) WHERE status IN (‘assigned’, ‘reported’) for the escalation poll.

**outbox**

| Column | Type and rules |
| --- | --- |
| id | bigint identity primary key |
| event\_type | text, not null, CHECK in the event list in section 7 |
| aggregate\_id | uuid, not null (the incident id) |
| payload | jsonb, not null, no personal data beyond ids |
| created\_at | timestamptz, default now() |
| published\_at | timestamptz, nullable |
| attempts | integer, not null, default 0 |

Index on (published\_at, id) WHERE published\_at IS NULL for the worker.

**escalations**

| Column | Type and rules |
| --- | --- |
| id | bigint identity primary key |
| incident\_id | uuid, not null, FK incidents |
| level | integer, not null, CHECK between 1 and 2 |
| escalated\_to\_team\_id | uuid, nullable |
| created\_at | timestamptz, default now() |

Unique (incident\_id, level). This is the final guard against duplicate escalation.

**Grants:** app role gets SELECT, INSERT, UPDATE on `venue_incident_routes`, SELECT and INSERT on `escalations` and `outbox`, and UPDATE on `outbox` only for `published_at` and `attempts`, enforced by a column grant. No DELETE on any of them.

## 5. Routing and acknowledgement rules

**Due time.** On creation, `due_at = created_at + window(severity)`. Fixed defaults in code:

| Severity | Acknowledge within | Escalate level 1 after | Escalate level 2 after |
| --- | --- | --- | --- |
| critical | 5 min | 10 min | 20 min |
| high | 15 min | 30 min | 60 min |
| medium | 60 min | 120 min | 240 min |
| low | 240 min | 480 min | 960 min |

Level 1 means the venue manager team escalation; level 2 means admin notification. Timers stop when the incident is acknowledged, assigned to a team by a manager, or leaves the open states.

**Routing on creation.** Inside the create transaction:

1. Look up `venue_incident_routes` for (venue, type).
2. If a route exists and its team is active, set `assigned_team_id`, `status = 'assigned'`, `routed_by = 'rule'`.
3. If the team is inactive or no route exists, leave the incident `reported` and write an outbox event `incident.unrouted`.
4. Write `incident.routed` to the outbox when routing succeeds.

Manual assignment from PRD 03 always overrides: it sets `routed_by = 'manual'` and cancels pending routing for that incident.

**Acknowledgement.** Only the assigned team (responder on that team, or manager/admin) may acknowledge. Acknowledge sets `acknowledged_at` and `acknowledged_by`, and writes `incident.acknowledged`. It is rejected with 409 `INVALID_TRANSITION` unless the incident is `assigned`, and with 409 `ALREADY_ACKNOWLEDGED` if already set. Acknowledgement does not change status; the PRD 03 transition to `in_progress` remains the work step.

**Escalation.** The worker escalates an incident when `status IN ('reported','assigned')`, `acknowledged_at IS NULL`, and `now() >= due_at + offset(level)` for the next level. Escalation to level 1 sets the incident’s `escalation_level = 1`, inserts an `escalations` row, and writes `incident.escalated`. Level 2 does the same. Level 1 targets the venue’s manager team if one is configured; if none exists, the event is still written with a null target and an `incident.unrouted` record. Escalation never changes assignment or status.

## 6. Functional requirements

- FR-1: Routing runs in the same transaction as incident creation; a failed routing rolls back the incident.
- FR-2: Routing never assigns to an inactive team.
- FR-3: A manual assignment overrides routing and sets `routed_by = 'manual'`.
- FR-4: Acknowledgement is idempotent for the same actor: a repeat returns the existing acknowledgement with 200 and no new outbox row.
- FR-5: Escalation is written only with its `escalations` row and `incident.escalated` event in one transaction.
- FR-6: A second escalation attempt for the same level is a no-op, enforced by `UNIQUE (incident_id, level)`.
- FR-7: Escalation stops once an incident is cancelled or closed.
- FR-8: Outbox rows are never updated except `published_at` and `attempts`, and never deleted.
- FR-9: Outbox payloads contain ids and type/severity only; no title, description, comment body, or contact details.

## 7. Outbox and worker

**Events:** `incident.routed`, `incident.unrouted`, `incident.acknowledged`, `incident.escalated`.

**Delivery:** a worker polls `outbox WHERE published_at IS NULL ORDER BY id LIMIT n FOR UPDATE SKIP LOCKED`, hands each event to a publisher interface, and on success sets `published_at`. On failure it increments `attempts` and leaves the row for retry. Delivery is at least once, so every consumer must be idempotent on `outbox.id`.

**Publisher:** in this module the publisher is a logging adapter. PRD 06 replaces it with real delivery. Interface: `publish(event) -> Promise`.

**Escalation worker:** polls `incidents` for overdue rows using the index in section 4, processes each in its own transaction, and relies on `UNIQUE (incident_id, level)` for safety when two workers overlap.

## 8. API

| Method | Path | Permission | Success | Errors |
| --- | --- | --- | --- | --- |
| GET | /venues/:venueId/routing | routing:view | 200 | 404 |
| PUT | /venues/:venueId/routing/:incidentType | routing:manage | 200 | 400, 403, 404, 409 |
| DELETE | /venues/:venueId/routing/:incidentType | routing:manage | 204 | 403, 404 |
| POST | /venues/:venueId/incidents/:incidentId/acknowledge | incidents:acknowledge | 200 | 403, 404, 409 |
| GET | /venues/:venueId/incidents/:incidentId/escalations | escalations:view | 200 | 404 |
| GET | /ops/outbox | outbox:view | 200 | 401, 403 |

All venue routes are bearer, venueScoped and noStore. `/ops/outbox` is admin-only, not venue-scoped, and returns ids and event types only.

**Routing rule write:** `PUT` with `{ "teamId": "..." }`. Returns 409 `TEAM_NOT_ACTIVE` for an inactive team, 404 for a team outside the venue.

## 9. Concurrency

- **Two workers escalate one incident:** both attempt level 1; the unique constraint lets exactly one insert, and the other becomes a no-op. Tested with a barrier, 5000 ms timeout, and a negative control that removes the constraint to show a duplicate.
- **Routing versus team deactivation:** routing reads the team under `FOR SHARE`; deactivation takes `FOR UPDATE`. Only one proceeds, so an incident is never routed to a team deactivated at the same moment.
- **Two publishers take one outbox row:** `FOR UPDATE SKIP LOCKED` ensures one claims it.
- **Acknowledgement versus escalation:** both lock the incident row. If acknowledgement commits first, escalation re-reads `acknowledged_at` under the lock and skips.

## 10. Non-functional requirements

- Escalation poll uses the partial index and does not scan closed incidents.
- Outbox growth is bounded by a retention note: published rows older than 30 days may be archived by a later job; not in this module.
- Worker crashes never lose an outbox event, since the row remains unpublished until success.

## 11. Acceptance criteria

- [ ] Creating an incident with an active routed team sets status `assigned` and writes `incident.routed` in the same transaction.
- [ ] Creating an incident with no route or an inactive team leaves it `reported` and writes `incident.unrouted`.
- [ ] A manual assignment overrides routing and records `routed_by = 'manual'`.
- [ ] Acknowledgement by the assigned team sets timestamps and writes one event; a repeat returns 200 with no new event.
- [ ] An overdue unacknowledged incident escalates once per level, even with two workers.
- [ ] Escalation stops for cancelled and closed incidents.
- [ ] The outbox worker sets `published_at` only after publish succeeds.
- [ ] No outbox payload contains titles, descriptions, comment bodies or contact details.
- [ ] The app role cannot DELETE outbox, escalation or routing rows.

## 12. Test plan

- **Unit (fakes):** due-time calculation per severity, routing decision, acknowledgement rules, escalation level selection, outbox payload shape.
- **Route:** 401, 403 per role, 404 cross-venue, idempotent acknowledgement, routing rule validation, `/ops/outbox` admin-only.
- **Database (app role):** routing on create, inactive-team skip, manual override, acknowledgement, escalation with the unique constraint, outbox write atomicity (a forced failure rolls back both the change and the event), column-level grant on outbox, DELETE denied.
- **Concurrency:** two escalation workers on one incident; two outbox publishers on one row; routing versus team deactivation. Each with a barrier, 5000 ms timeout, and a negative control.

## 13. Work breakdown

1. Migration: routing table, incident columns, outbox, escalations, index, column grants
2. Fixed severity windows and the routing decision as pure code, with unit tests
3. Repository and service for routing and acknowledgement
4. Outbox helper, publisher interface and logging adapter
5. Escalation worker and outbox worker
6. Controller, routes and route tests
7. Database and concurrency tests
8. Walk-through script and PROGRESS entry, after verification

## 14. Open questions

- Should a manager be able to reroute an incident already `in_progress`? (Recommended: no; only `reported` or `assigned` incidents can be routed or rerouted.)
- Should level 2 escalation also reassign the incident? (Recommended: no; escalation notifies and records, and reassignment stays manual.)
- Is `incidents:acknowledge` a new permission or a reuse of an existing key? (Recommended: check `permissions.js` first; add it only if absent.)
- Should the outbox worker run in the same process as the API? (Recommended: yes for this project, with a separate entry point so it can be split later.)
