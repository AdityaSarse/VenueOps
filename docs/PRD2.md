# VenueOps PRD 02: Venues, Locations and Teams

Author: Aditya Sarse | Module 2 of 9 | Version 1.0 | December 2026 | Parent: VenueOps PRD | Depends on: PRD 01

## 1. Purpose

This module describes where incidents happen and who responds to them. A venue (a stadium, an arena) has a hierarchy of locations (Gate 2, Food Court B, Block C) and teams (security, medical, maintenance, operations) whose members respond. Incident reporting (PRD 03), assignment and escalation (PRD 04) and analytics (PRD 08) all depend on this data, and venue scoping from PRD 01 is what keeps one venue's data away from another.

## 2. Scope

### In scope

- Venue management: create, view, update, deactivate
- Location hierarchy inside a venue: create, view, rename, move, deactivate
- Teams inside a venue: create, view, update, deactivate
- Team membership and one team lead per team
- Venue scoping on every read and write, using the helper from PRD 01
- Audit records for every change
- Demo seed data: locations and teams for the two seeded venues

### Out of scope (version 1)

- Assigning users to venues (PRD 01, admin user management)
- Incident routing rules, such as the default team for an incident type (PRD 04)
- Maps, floor plans, geo coordinates, capacity
- Shift schedules and on-call rotations
- Hard deletion of venues, locations or teams (incidents will reference them)

## 3. Roles and permissions

Admin is global. Manager, responder and reporter see only the venues linked to their account. These permissions use the existing matrix: venues:view for reads and venues:manage for writes.

| Action | Admin | Manager | Responder | Reporter |
| --- | --- | --- | --- | --- |
| Create or update venues | Yes | No | No | No |
| View venues | All venues | Own venues | Own venues | Own venues |
| Create, move, rename or deactivate locations | Yes | No | No | No |
| View locations | All | Own venues | Own venues | Own venues |
| Create, update or deactivate teams | Yes | No | No | No |
| Add or remove team members, set the lead | Yes | No | No | No |
| View teams | All | Own venues | Own venues | Own venues |
| See member email addresses | Yes | Yes | No | No |

Readers outside their venues get 404, never 403, so venue IDs cannot be probed. Managers get read access only in this version. Letting managers maintain their own venue's teams is an open question (section 14).

## 4. User stories

- As an admin, I create a venue with its time zone so incidents later show the right local time.
- As an admin, I build a location tree for a venue (stands, gates, food courts) so reporters can pick the exact place.
- As an admin, I move a location under a different parent when the venue is reorganized.
- As an admin, I deactivate a location that is closed, and its sub-locations go with it.
- As an admin, I create teams and add responders to them, and I name one lead per team.
- As a reporter, I see the active locations of my venue, so I can report an incident at the right place.
- As a manager, I see the teams of my venue and who is on them.
- As any non-admin user, I can never see another venue's locations or teams.

## 5. Functional requirements

### 5.1 Venues

- FR-1: A venue has a name (1 to 120 characters, trimmed, unique case-insensitively), an optional address (up to 300 characters), a time zone and an active flag.
- FR-2: The time zone must be a valid IANA name, such as Asia/Kolkata. Invalid values return 400.
- FR-3: Venues are never deleted. Deactivating a venue hides it from non-admin users and blocks new locations and teams in it.
- FR-4: Reactivating a venue restores access. Its locations and teams keep their own active flags.
- FR-5: GET /venues returns only venues the caller may access. Admin can include inactive ones with a filter.

### 5.2 Locations

- FR-6: A location belongs to one venue, has a name (1 to 100 characters), a kind and an optional parent in the same venue.
- FR-7: Kinds: area, gate, stand, concourse, food\_court, room, parking, other.
- FR-8: Names are unique case-insensitively among siblings under the same parent, so two locations named Gate 1 cannot share a parent.
- FR-9: The tree has at most 4 levels below the venue. Creating or moving a location that would exceed this returns 409 with the code MAX\_DEPTH\_EXCEEDED.
- FR-10: A parent must be in the same venue. A location cannot become its own parent or move under one of its descendants (409 CYCLE\_NOT\_ALLOWED).
- FR-11: Moving a location moves its whole subtree.
- FR-12: Deactivating a location also deactivates all its descendants in one transaction. Reactivating a location requires its parent to be active and does not reactivate descendants.
- FR-13: GET returns a flat list with parent\_id (the client builds the tree). By default only active locations are returned, and admin can ask for all.

### 5.3 Teams

- FR-14: A team belongs to one venue, has a name (1 to 100 characters, unique case-insensitively within the venue), a type (security, medical, maintenance, operations) and an active flag.
- FR-15: Teams are never deleted. Deactivating a team stops new assignments to it (enforced in PRD 04) and keeps its history.
- FR-16: A venue can have several teams of the same type, such as Security North and Security South.

### 5.4 Team members

- FR-17: Only active users with the role responder or manager can be team members. Reporters and admins cannot.
- FR-18: A user can be added to a team only if the user belongs to that venue (a row in user\_venues).
- FR-19: A user can be a member of several teams in the same venue.
- FR-20: A team has at most one lead, and the lead must be a member. Setting a new lead replaces the old one in one transaction.
- FR-21: When a user is removed from a venue or deactivated, their memberships in that venue stop counting. The PRD 01 user management code removes the memberships in the same transaction when the venue link is removed.
- FR-22: The member list shows id, name, role and the lead flag. The email is included only for admin and manager.

### 5.5 Access and scoping

- FR-23: Every query is scoped by the caller's allowed venue IDs through the venue-scope helper from PRD 01. Repository functions require the scope argument, so a controller cannot forget it.
- FR-24: A venue, location, team or member outside the caller's scope returns 404.
- FR-25: A location or team in the URL must belong to the venue in the URL. A mismatch returns 404.
- FR-26: All write routes require venues:manage and run after the forced password change check.

### 5.6 Audit

- FR-27: Every create, update, move, deactivation, reactivation, member change and lead change writes an audit\_log row with the actor, the action, the entity type and id, and the changed fields (before and after).
- FR-28: The audit row is written in the same transaction as the change.

## 6. Data model

The venues table already exists from the PRD 01 migrations (id, name unique, address, timezone, is\_active, created\_at, updated\_at). This module adds three tables. All ids are uuid with gen\_random\_uuid(), times are timestamptz, and updated\_at uses the shared trigger.

| Table | Columns and rules |
| --- | --- |
| locations | id, venue\_id (FK venues, ON DELETE RESTRICT), parent\_id (nullable), name, kind (CHECK in the list above), is\_active, created\_at, updated\_at. Unique (venue\_id, id) and a composite FK (venue\_id, parent\_id) to locations (venue\_id, id) so a parent is always in the same venue. Unique index on (venue\_id, parent\_id or a nil placeholder, lower(name)) for sibling names. Index on (venue\_id, parent\_id). |
| teams | id, venue\_id (FK venues, ON DELETE RESTRICT), name, type (CHECK), is\_active, created\_at, updated\_at. Unique (venue\_id, id). Unique index on (venue\_id, lower(name)). Index on (venue\_id, type, is\_active). |
| team\_members | team\_id (FK teams, ON DELETE CASCADE), user\_id (FK users, ON DELETE RESTRICT), is\_lead, created\_at. Primary key (team\_id, user\_id). Partial unique index on (team\_id) where is\_lead is true, so a team has one lead. Index on (user\_id). |

App role grants (each new table needs its own, as noted in PRD 01): locations and teams get SELECT, INSERT, UPDATE. team\_members gets SELECT, INSERT, UPDATE, DELETE. Nothing is granted DELETE except team\_members. A new migration creates the tables and another grants privileges, and both need owner approval before they run.

Rules that SQL cannot express alone are enforced in the service inside a transaction: the 4-level depth limit, the cycle check (a recursive query on descendants), member eligibility (role and user\_venues), and the lead being a member.

## 7. API specification

Errors use the standard shape (code, message, requestId, optional details). Writes require venues:manage. Reads require venues:view and are scoped.

| Method | Path | Purpose | Success | Errors |
| --- | --- | --- | --- | --- |
| POST | /venues | Create venue | 201 | 400, 403, 409 |
| GET | /venues | List accessible venues (filters: active, search, cursor pagination) | 200 | 400 |
| GET | /venues/:venueId | One venue | 200 | 404 |
| PATCH | /venues/:venueId | Update name, address, timezone, is\_active | 200 | 400, 403, 404, 409 |
| POST | /venues/:venueId/locations | Create location | 201 | 400, 403, 404, 409 |
| GET | /venues/:venueId/locations | Flat list with parent ids (filter: active, kind) | 200 | 404 |
| GET | /venues/:venueId/locations/:locationId | One location | 200 | 404 |
| PATCH | /venues/:venueId/locations/:locationId | Rename, change kind, move (parentId), activate or deactivate | 200 | 400, 403, 404, 409 |
| POST | /venues/:venueId/teams | Create team | 201 | 400, 403, 404, 409 |
| GET | /venues/:venueId/teams | List teams (filter: type, active) | 200 | 404 |
| GET | /venues/:venueId/teams/:teamId | Team with its members | 200 | 404 |
| PATCH | /venues/:venueId/teams/:teamId | Update name, type, is\_active | 200 | 400, 403, 404, 409 |
| POST | /venues/:venueId/teams/:teamId/members | Add member (userId, isLead optional) | 201 | 400, 403, 404, 409 |
| PATCH | /venues/:venueId/teams/:teamId/members/:userId | Set or clear lead | 200 | 400, 403, 404 |
| DELETE | /venues/:venueId/teams/:teamId/members/:userId | Remove member | 204 | 403, 404 |

Error codes in this module: VALIDATION\_ERROR, NOT\_FOUND, NAME\_TAKEN (409), MAX\_DEPTH\_EXCEEDED (409), CYCLE\_NOT\_ALLOWED (409), PARENT\_INACTIVE (409), VENUE\_INACTIVE (409), MEMBER\_NOT\_ELIGIBLE (409), ALREADY\_MEMBER (409).

List endpoints accept limit (default 50, maximum 200) and a cursor for venues and teams. Locations are returned as one list per venue, capped at 2000 rows.

## 8. Key flows

1. Create location: validate, check the venue is active, load the parent with the scope, check its depth, insert, write the audit row, all in one transaction.
2. Move location: lock the location, check the new parent is in the same venue and active, check it is not the location or a descendant, check the subtree depth, update, audit.
3. Deactivate location: lock the location, update it and every descendant in one statement, audit with the number of rows changed.
4. Add member: lock the team, check the user is active, has an eligible role and belongs to the venue, insert, and if isLead is true clear the old lead first, then audit.
5. Deactivate venue: set the flag, audit. New locations and teams are blocked, existing data is untouched.

## 9. Edge cases

- Two admins move the same location at once: the row lock makes the second request re-check the tree, and one may get CYCLE\_NOT\_ALLOWED or MAX\_DEPTH\_EXCEEDED.
- A name differs only by letter case: NAME\_TAKEN (409).
- Moving a location to a different venue is not allowed. Create a new one instead.
- Removing the lead from the team clears the lead flag. A team with no lead is valid.
- A user changes role from responder to reporter: PRD 01 user management removes their team memberships in the same transaction.
- A deactivated venue still returns 200 to admin and 404 to others.
- Reactivating a location whose parent is inactive returns PARENT\_INACTIVE (409).

## 10. Non-functional requirements

- List endpoints respond within 200 ms at the 95th percentile with 20 venues, 500 locations per venue and 50 teams per venue.
- Every query uses the indexes in section 6. Check the plan of the location list and the descendant queries with EXPLAIN.
- Venue scoping is enforced in the repository layer, not in controllers.
- No personal data is returned that the caller's role should not see (member emails).
- Inputs are validated with zod and strict objects. Unknown fields are rejected.

## 11. Acceptance criteria

- [ ] Admin can create, update and deactivate venues, and invalid time zones are rejected.
- [ ] Admin can build a location tree up to 4 levels, move subtrees, and cycles and over-deep moves are rejected.
- [ ] Duplicate sibling names and duplicate team names are rejected regardless of letter case.
- [ ] Deactivating a location deactivates its descendants, and reactivation needs an active parent.
- [ ] A team has at most one lead, who is always a member, and only eligible users of the venue can join.
- [ ] A manager, responder or reporter sees only their own venues, and a request for another venue returns 404 on every route.
- [ ] Only admin can write, and every write route declares venues:manage in the route registry.
- [ ] Every change writes an audit row in the same transaction, and a failed change leaves no audit row.
- [ ] Member emails are hidden from responders and reporters.
- [ ] The app role has the exact grants in section 6 and cannot delete locations or teams.
- [ ] Migrations run up, down and up again on the throwaway database.

## 12. Test plan

- Unit: name and time zone validation, depth and cycle logic with fakes, member eligibility rules, role-based field filtering for member emails.
- Integration (throwaway database, through the app role): the full venue, location and team flows, deactivation cascade, move subtree, duplicate names with different letter case, one-lead rule under concurrent requests, venue isolation between the two seeded venues for all four roles, and rejection of DELETE on locations and teams by the app role.
- Route coverage: the existing registry test fails if any new route lacks a permission.
- Migration test: up, down, up, plus constraint checks with information\_schema.

## 13. Work breakdown (one GitHub issue each)

1. Migrations for locations, teams and team\_members, plus the grants migration (owner approval first)
2. Venue repository, service and routes with scoping
3. Location repository and service: tree rules, depth, cycles, deactivation cascade
4. Location routes and validation
5. Team repository, service and routes
6. Team member rules and routes
7. Audit writing for all changes in the same transaction
8. Extend the seed with locations and teams for both demo venues
9. Integration and isolation tests, plus the migration tests

Build in this order. The interview-critical parts are 3 and 6, because they contain the transaction and locking logic.

## 14. Dependencies and open questions

### Dependencies

- The venue-scope helper and admin user management from PRD 01 (work items 6 and 7) should be finished first. Items 2 to 9 above call the scope helper, and member eligibility needs the user\_venues rules from PRD 01.
- PRD 04 will add routing rules (the default team per incident type) and will block deactivating a team that has open incidents.
- PRD 03 will make incidents reference locations, so hard deletion stays off.

### Open questions

- Should managers be allowed to maintain teams and members for their own venue later?
- Should deactivating a location with open incidents be blocked once incidents exist? (Decided when PRD 03 is written.)
- Is a 4-level depth limit enough for the demo venues?
- Do you want a location code or short name, such as G2, for use in reports and labels?
