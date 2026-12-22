import { describe, expect, it } from 'vitest';

import { INCIDENT_STATUSES } from '../src/modules/incidents/incidents.transitions.js';
import {
  assignIncidentBody,
  createIncidentBody,
  createIncidentCommentBody,
  idempotencyKeyHeader,
  INCIDENT_SEVERITIES,
  INCIDENT_TYPES,
  incidentParams,
  listIncidentsQuery,
  transitionIncidentBody,
  updateIncidentBody,
  venueIdParams,
} from '../src/modules/incidents/incidents.schemas.js';

const VENUE_ID = '11111111-1111-4111-8111-111111111111';
const INCIDENT_ID = '22222222-2222-4222-8222-222222222222';
const LOCATION_ID = '33333333-3333-4333-8333-333333333333';
const TEAM_ID = '44444444-4444-4444-8444-444444444444';
const USER_ID = '55555555-5555-4555-8555-555555555555';

function validCreateBody(overrides = {}) {
  return {
    locationId: LOCATION_ID,
    type: 'fire_safety',
    severity: 'high',
    title: 'Smoke near Gate 4',
    description: 'Smoke reported near the north entrance.',
    ...overrides,
  };
}

describe('incident schemas', () => {
  it('trims and accepts a valid create body', () => {
    const result = createIncidentBody.safeParse(
      validCreateBody({
        title: '  Smoke near Gate 4  ',
        description: '  Smoke reported near the north entrance.  ',
      }),
    );

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      locationId: LOCATION_ID,
      type: 'fire_safety',
      severity: 'high',
      title: 'Smoke near Gate 4',
      description: 'Smoke reported near the north entrance.',
    });
  });

  it('accepts only the supported incident types and severities', () => {
    for (const type of INCIDENT_TYPES) {
      expect(createIncidentBody.safeParse(validCreateBody({ type })).success).toBe(
        true,
      );
    }

    for (const severity of INCIDENT_SEVERITIES) {
      expect(
        createIncidentBody.safeParse(validCreateBody({ severity })).success,
      ).toBe(true);
    }

    expect(
      createIncidentBody.safeParse(validCreateBody({ type: 'other' })).success,
    ).toBe(false);
    expect(
      createIncidentBody.safeParse(validCreateBody({ severity: 'urgent' }))
        .success,
    ).toBe(false);
  });

  it('enforces incident text bounds after trimming', () => {
    expect(
      createIncidentBody.safeParse(validCreateBody({ title: '   ' })).success,
    ).toBe(false);
    expect(
      createIncidentBody.safeParse(validCreateBody({ title: 'a'.repeat(121) }))
        .success,
    ).toBe(false);
    expect(
      createIncidentBody.safeParse(validCreateBody({ title: 'a'.repeat(120) }))
        .success,
    ).toBe(true);
    expect(
      createIncidentBody.safeParse(validCreateBody({ description: '   ' }))
        .success,
    ).toBe(false);
    expect(
      createIncidentBody.safeParse(
        validCreateBody({ description: 'a'.repeat(4001) }),
      ).success,
    ).toBe(false);
    expect(
      createIncidentBody.safeParse(
        validCreateBody({ description: 'a'.repeat(4000) }),
      ).success,
    ).toBe(true);
  });

  it('rejects invalid create fields and unknown keys', () => {
    expect(
      createIncidentBody.safeParse(validCreateBody({ locationId: 'not-a-uuid' }))
        .success,
    ).toBe(false);
    expect(
      createIncidentBody.safeParse(validCreateBody({ status: 'reported' }))
        .success,
    ).toBe(false);
    expect(
      createIncidentBody.safeParse(validCreateBody({ title: undefined })).success,
    ).toBe(false);
  });

  it('parses incident list filters and pagination defaults', () => {
    const result = listIncidentsQuery.safeParse({
      status: 'assigned',
      type: 'security',
      severity: 'critical',
      locationId: LOCATION_ID,
      teamId: TEAM_ID,
      reporterId: USER_ID,
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-02T00:00:00.000Z',
      q: '  gate  ',
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      status: 'assigned',
      type: 'security',
      severity: 'critical',
      locationId: LOCATION_ID,
      teamId: TEAM_ID,
      reporterId: USER_ID,
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-02T00:00:00.000Z',
      q: 'gate',
      limit: 50,
    });

    expect(listIncidentsQuery.safeParse({}).data).toEqual({ limit: 50 });
  });

  it('requires at least three characters for list search', () => {
    expect(listIncidentsQuery.safeParse({ q: 'ab' }).success).toBe(false);
    expect(listIncidentsQuery.safeParse({ q: 'abc' }).success).toBe(true);
  });

  it('accepts every incident status as a list filter', () => {
    for (const status of INCIDENT_STATUSES) {
      expect(listIncidentsQuery.safeParse({ status }).success).toBe(true);
    }

    expect(listIncidentsQuery.safeParse({ status: 'unknown' }).success).toBe(
      false,
    );
  });

  it('validates incident list ranges, limits, cursors, and unknown keys', () => {
    expect(
      listIncidentsQuery.safeParse({
        from: '2026-01-02T00:00:00.000Z',
        to: '2026-01-01T00:00:00.000Z',
      }).success,
    ).toBe(false);
    expect(
      listIncidentsQuery.safeParse({
        from: '2026-01-01T00:00:00.000Z',
        to: '2026-01-01T00:00:00.000Z',
      }).success,
    ).toBe(true);
    expect(
      listIncidentsQuery.safeParse({ from: 'not-a-date' }).success,
    ).toBe(false);
    expect(listIncidentsQuery.safeParse({ limit: '0' }).success).toBe(false);
    expect(listIncidentsQuery.safeParse({ limit: '201' }).success).toBe(false);
    expect(listIncidentsQuery.safeParse({ limit: '200' }).success).toBe(true);
    expect(
      listIncidentsQuery.safeParse({ cursor: 'a'.repeat(513) }).success,
    ).toBe(false);
    expect(
      listIncidentsQuery.safeParse({ search: 'gate' }).success,
    ).toBe(false);
  });

  it('requires at least one editable update field and trims text', () => {
    expect(updateIncidentBody.safeParse({}).success).toBe(false);
    const titleResult = updateIncidentBody.safeParse({
      title: '  Updated title  ',
    });
    expect(titleResult.success).toBe(true);
    expect(titleResult.data).toEqual({ title: 'Updated title' });

    const descriptionResult = updateIncidentBody.safeParse({
      description: '  Updated details  ',
    });
    expect(descriptionResult.success).toBe(true);
    expect(descriptionResult.data).toEqual({ description: 'Updated details' });
    expect(updateIncidentBody.safeParse({ title: '   ' }).success).toBe(false);
    expect(
      updateIncidentBody.safeParse({ locationId: LOCATION_ID }).success,
    ).toBe(false);
    expect(updateIncidentBody.safeParse({ type: 'security' }).success).toBe(
      false,
    );
  });

  it('validates assignment bodies', () => {
    expect(assignIncidentBody.safeParse({ teamId: TEAM_ID }).success).toBe(
      true,
    );
    expect(
      assignIncidentBody.safeParse({ teamId: TEAM_ID, userId: USER_ID }).success,
    ).toBe(true);
    expect(assignIncidentBody.safeParse({}).success).toBe(false);
    expect(
      assignIncidentBody.safeParse({ teamId: 'not-a-uuid' }).success,
    ).toBe(false);
    expect(
      assignIncidentBody.safeParse({ teamId: TEAM_ID, userId: null }).success,
    ).toBe(false);
    expect(
      assignIncidentBody.safeParse({ teamId: TEAM_ID, status: 'assigned' })
        .success,
    ).toBe(false);
  });

  it('validates transition bodies and trims optional notes', () => {
    const resolvedResult = transitionIncidentBody.safeParse({
      to: 'resolved',
      resolutionNote: '  Fire extinguished.  ',
    });
    expect(resolvedResult.success).toBe(true);
    expect(resolvedResult.data).toEqual({
      to: 'resolved',
      resolutionNote: 'Fire extinguished.',
    });

    const cancelledResult = transitionIncidentBody.safeParse({
      to: 'cancelled',
      reason: '  False alarm.  ',
    });
    expect(cancelledResult.success).toBe(true);
    expect(cancelledResult.data).toEqual({
      to: 'cancelled',
      reason: 'False alarm.',
    });
    expect(
      transitionIncidentBody.safeParse({ to: 'in_progress' }).success,
    ).toBe(true);
    expect(transitionIncidentBody.safeParse({ to: 'unknown' }).success).toBe(
      false,
    );
    expect(
      transitionIncidentBody.safeParse({ to: 'cancelled', reason: '   ' })
        .success,
    ).toBe(false);
    expect(
      transitionIncidentBody.safeParse({ to: 'resolved', resolutionNote: '' })
        .success,
    ).toBe(false);
    expect(
      transitionIncidentBody.safeParse({ to: 'closed', body: 'closed' }).success,
    ).toBe(false);
  });

  it('validates and trims incident comment bodies', () => {
    const commentResult = createIncidentCommentBody.safeParse({
      body: '  Team dispatched.  ',
    });
    expect(commentResult.success).toBe(true);
    expect(commentResult.data).toEqual({ body: 'Team dispatched.' });
    expect(
      createIncidentCommentBody.safeParse({ body: 'a'.repeat(2000) }).success,
    ).toBe(true);
    expect(createIncidentCommentBody.safeParse({ body: '   ' }).success).toBe(
      false,
    );
    expect(
      createIncidentCommentBody.safeParse({ body: 'a'.repeat(2001) }).success,
    ).toBe(false);
    expect(
      createIncidentCommentBody.safeParse({
        body: 'Update',
        userId: USER_ID,
      }).success,
    ).toBe(false);
  });

  it('validates incident route params', () => {
    expect(venueIdParams.safeParse({ venueId: VENUE_ID }).success).toBe(true);
    expect(
      incidentParams.safeParse({
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
      }).success,
    ).toBe(true);
    expect(incidentParams.safeParse({ venueId: VENUE_ID }).success).toBe(false);
    expect(
      incidentParams.safeParse({
        venueId: VENUE_ID,
        incidentId: 'not-a-uuid',
      }).success,
    ).toBe(false);
    expect(
      incidentParams.safeParse({
        venueId: VENUE_ID,
        incidentId: INCIDENT_ID,
        commentId: USER_ID,
      }).success,
    ).toBe(false);
  });

  it('enforces idempotency key bounds after trimming', () => {
    expect(idempotencyKeyHeader.safeParse('a'.repeat(8)).success).toBe(true);
    expect(idempotencyKeyHeader.safeParse('a'.repeat(128)).success).toBe(true);
    expect(idempotencyKeyHeader.safeParse(`  ${'a'.repeat(8)}  `).data).toBe(
      'a'.repeat(8),
    );
    expect(idempotencyKeyHeader.safeParse('a'.repeat(7)).success).toBe(false);
    expect(idempotencyKeyHeader.safeParse('a'.repeat(129)).success).toBe(false);
    expect(idempotencyKeyHeader.safeParse('        ').success).toBe(false);
  });
});
