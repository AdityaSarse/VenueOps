# VenueOps PRD 03: Incident Reporting and Lifecycle

Author: Aditya Sarse | Module 3 of 9 | Version 1.0 | Depends on: PRD 01, PRD 02

## 1. Purpose

This module is the core of the product. A staff member reports an incident at a location, the incident is stored with its type and severity, it moves through a controlled lifecycle, and every change is recorded. Assignment to teams is included as a manual action so the lifecycle can be used end to end. Automatic routing, escalation and notifications come in PRD 04 and PRD 06.

## 2. Scope

**In scope**
- Create an incident with an idempotency key
- Read, filter, search and paginate incidents
- Manual assignment to an active team in the same venue
- The full status lifecycle with validated transitions
- Comments on incidents
- An incident timeline built from the audit log
- Audit rows for every change

**Out of scope**
- Automatic routing and default teams per incident type (PRD 04)
- Acknowledgement timestamps and escalation timers (PRD 04)
- Notifications and real-time updates (PRD 06)
- Photo or file attachments
- AI-suggested type or severity

## 3. Roles and permissions

Add three permissions to the matrix: `incidents:report`, `incidents:view`, `incidents:manage`. Row-level rules are enforced in the service and repository, not in the matrix.

| Action | Admin | Manager | Responder | Reporter |
|---|---|---|---|---|
| Create incident | Yes | Yes | Yes | Yes |
| View incidents | All venues | Own venues, all | Own venues, assigned to own teams | Own venues, own reports only |
| Comment | Yes | Yes | Yes, on assigned | Yes, on own reports |
| Assign to a team | Yes | Yes | No | No |
| Move Assigned to In Progress | Yes | Yes | Own team only | No |
| Resolve (In Progress to Resolved) | Yes | Yes | Own team only | No |
| Close (Resolved to Closed) | Yes | Yes | No | No |
| Cancel | Yes | Yes | No | No |
| Reopen (Resolved to In Progress) | Yes | Yes | No | No |

Users outside the venue see 404. A responder who views an incident assigned to another team also gets 404.

## 4. Data model

**incidents**

| Column | Type and rules |
|---|---|
| id | uuid, primary key |
| venue_id | uuid, not null, FK venues |
| location_id | uuid, not null, composite FK (venue_id, id) to locations |
| type | text, CHECK in fire_safety, equipment, security, medical, maintenance |
| severity | text, CHECK in low, medium, high, critical |
| status | text, CHECK in reported, assigned, in_progress, resolved, closed, cancelled; default reported |
| title | text, trimmed, 1 to 120 characters |
| description | text, trimmed, 1 to 4000 characters |
| reporter_id | uuid, not null, FK users |
| assigned_team_id | uuid, nullable, composite FK (venue_id, id) to teams |
| assigned_user_id | uuid, nullable, FK users; must be a member of the assigned team |
| idempotency_key | text, nullable, not blank |
| resolution_note | text, nullable, required when resolved |
| status_reason | text, nullable, required for cancel and reopen |
| created_at, updated_at | timestamptz; updated_at uses the shared trigger |
| resolved_at, closed_at, cancelled_at | timestamptz, nullable |

Constraints and indexes:
- Unique (reporter_id, idempotency_key) where idempotency_key is not null
- Index (venue_id, status, created_at, id) for the main list
- Index (assigned_team_id, status) for team queues
- Index (location_id, created_at) for location history
- GIN index on to_tsvector('simple', title || ' ' || description) for search
- CHECK that resolution_note is present when status is resolved or closed
- CHECK that status_reason is present when status is cancelled

**incident_comments**: id (bigint identity), incident_id (FK, incidents are never deleted), author_id (FK users), body (1 to 2000 characters), created_at. Comments are append-only, so the app role gets SELECT and INSERT only.

**Audit**: no new event table. Every change writes to the existing `audit_log` with entity_type `incident`. The timeline endpoint reads `audit_log` filtered by entity id.

**Grants**: incidents gets SELECT, INSERT, UPDATE. Comments get SELECT and INSERT. Nothing is granted DELETE. The migration includes the grant changes and the down step.

## 5. Status lifecycle

| From | To | Who | Requirement |
|---|---|---|---|
| (new) | Reported | Any reporter | At creation |
| Reported | Assigned | Manager or admin | Team must be active and in the venue |
| Reported | Cancelled | Manager or admin | Reason required |
| Assigned | In Progress | Admin, manager, or a member of the assigned team | None |
| Assigned | Cancelled | Manager or admin | Reason required |
| In Progress | Resolved | Admin, manager, or a member of the assigned team | Resolution note required |
| Resolved | Closed | Manager or admin | None |
| Resolved | In Progress | Manager or admin | Reason required (reopen) |

Any other transition returns 409 INVALID_TRANSITION. A status change that also changes the assignment is one request: assignment is only allowed from Reported.

Closed and cancelled incidents are read-only apart from comments.

## 6. Functional requirements

**Create**
- FR-1: POST requires an Idempotency-Key header of 8 to 128 characters.
- FR-2: The reporter must have access to the venue, and the location must be active and in that venue.
- FR-3: A venue that is inactive returns 409 VENUE_INACTIVE.
- FR-4: Type and severity are required and must be in their lists.
- FR-5: A replay with the same key and the same body returns the original incident with HTTP 200 and the header `Idempotent-Replayed: true`.
- FR-6: A replay with the same key and a different body returns 409 IDEMPOTENCY_CONFLICT.
- FR-7: Creation writes one audit row in the same transaction.

**Read**
- FR-8: GET /incidents accepts status, type, severity, locationId, teamId, reporterId, from, to, q (search), limit (default 50, maximum 200) and cursor. It is ordered by created_at DESC, id DESC.
- FR-9: The search term is matched against title and description with Postgres full-text search, and it is escaped so it is never interpreted as SQL.
- FR-10: The detail endpoint returns the incident, its comments, and its timeline.
- FR-11: Responders receive only incidents assigned to their own teams, and reporters receive only their own reports.

**Transitions**
- FR-12: Every transition locks the incident row with FOR UPDATE, re-reads the status inside the transaction, and then checks the table in section 5.
- FR-13: Assignment checks that the team is active and in the venue (TEAM_NOT_ACTIVE, 409, otherwise). It also checks that the assignee, when given, is an eligible member of that team.
- FR-14: Resolution requires a non-blank resolution note. Cancel and reopen require a non-blank reason. Missing values return 400 VALIDATION_ERROR.
- FR-15: Each transition writes one audit row with the from status, to status, and the reason or note.

**Comments**
- FR-16: Comments are added to an incident the caller can view. They are never edited or deleted.
- FR-17: A comment on a closed incident is allowed only for manager and admin.

**Edits**
- FR-18: Title and description can be changed by the reporter only while the incident is Reported, and by manager or admin until it is Closed. Every edit is audited with before and after values.

## 7. API

| Method | Path | Permission | Success | Errors |
|---|---|---|---|---|
| POST | /venues/:venueId/incidents | incidents:report | 201 (200 on replay) | 400, 403, 404, 409 |
| GET | /venues/:venueId/incidents | incidents:view | 200 | 400, 404 |
| GET | /venues/:venueId/incidents/:incidentId | incidents:view | 200 | 404 |
| PATCH | /venues/:venueId/incidents/:incidentId | incidents:view, plus role rules | 200 | 400, 403, 404, 409 |
| POST | /venues/:venueId/incidents/:incidentId/assign | incidents:manage | 200 | 400, 403, 404, 409 |
| POST | /venues/:venueId/incidents/:incidentId/transitions | incidents:manage | 200 | 400, 403, 404, 409 |
| POST | /venues/:venueId/incidents/:incidentId/comments | incidents:view | 201 | 400, 404 |
| GET | /venues/:venueId/incidents/:incidentId/timeline | incidents:view | 200 | 404 |

All routes are bearer, venueScoped, and noStore. The registry rule from PRD 02 applies: every `:venueId` path declares venueScoped.

Transition request: `{ "to": "resolved", "resolutionNote": "Fire contained, area cleared." }`. Cancel and reopen take `reason`.

Error codes new in this module: INVALID_TRANSITION (409), TEAM_NOT_ACTIVE (409), IDEMPOTENCY_CONFLICT (409), VENUE_INACTIVE (409, already used in PRD 02), LOCATION_INACTIVE (409), IDEMPOTENCY_KEY_REQUIRED (400). Check each against existing codes before use.

## 8. Concurrency

- **Two transitions on one incident:** both lock the row, so one applies and the other re-reads the new status and returns INVALID_TRANSITION. Tested with two connections and a barrier, as in the Stage 3 and 4 concurrency tests.
- **Duplicate creates with one key:** the unique index is the final guard. The second insert waits on the first, then either returns the original row (replay) or fails with a conflict. The service maps the unique violation to the replay path, never to a 500.
- **Assignment and team deactivation:** assignment locks the team row FOR SHARE. Team deactivation takes its row FOR UPDATE. Only one of them proceeds, so an incident is never assigned to a team that was deactivated at the same moment.

## 9. Non-functional requirements

- The main list responds within 200 ms at the 95th percentile with 100,000 incidents in one venue, measured with EXPLAIN on the indexes above.
- Search uses the GIN index and never a sequential scan on large venues.
- No incident data appears in server logs beyond request IDs and identifiers.

## 10. Acceptance criteria

- [ ] A reporter creates an incident with an idempotency key, and a replay returns the same incident without a duplicate.
- [ ] A different body with the same key returns IDEMPOTENCY_CONFLICT.
- [ ] Every status change follows the table in section 5, and every other change returns INVALID_TRANSITION.
- [ ] Two concurrent transitions on one incident produce one success and one INVALID_TRANSITION.
- [ ] Reporters see only their own reports, and responders see only their teams' incidents.
- [ ] Users outside the venue, and responders outside their team, get 404.
- [ ] Assigning to an inactive or foreign-venue team fails.
- [ ] Every change writes one audit row in the same transaction, and a failed change writes none.
- [ ] The app role cannot DELETE incidents or comments.
- [ ] Search with `%` and `_` matches literally.

## 11. Test plan

- **Unit (fakes):** transition table, reason and note rules, idempotency decision logic, filter parsing, cursor encoding.
- **Route:** 401, 403 for each role on each action, 404 for cross-venue and cross-team, 400 for missing reason or note, Idempotent-Replayed header, no-store.
- **Database (app role):** create and replay, conflict on changed body, full lifecycle, reopen, assignment rules, filter and pagination, search escaping, comment append-only, DELETE denied, audit rows.
- **Concurrency:** two concurrent transitions on one incident with a barrier and a 5000 ms timeout, plus a negative control that removes the row lock and shows both transitions succeed.

## 12. Work breakdown

1. Migration: incidents, incident_comments, indexes, constraints, grants
2. Permission matrix entries and route definitions
3. Schemas and the transition table as pure code
4. Repository: create, list, detail, lock, update, comments, timeline read
5. Service: idempotency, transitions, assignment, edits, comments
6. Controller and routes
7. Unit and route tests
8. Database tests and the concurrency test with its negative control
9. Walk-through script, following the PRD 01 and PRD 02 pattern

## 13. Open questions

- Should a reporter be able to cancel their own report while it is still Reported? (Recommended: yes, with a reason.)
- Should managers be able to cancel critical incidents, or should that need admin? (Recommended: admin only.)
- Is reopening limited to manager and admin, or should the assigned team be able to reopen? (Recommended: manager and admin only.)
- Should the timeline include comments, or only status and assignment changes? (Recommended: both, ordered by time.)