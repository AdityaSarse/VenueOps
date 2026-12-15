import { describe, expect, it } from 'vitest';

import {
  addTeamMemberBody,
  createTeamBody,
  listTeamsQuery,
  teamIdParams,
  teamMemberParams,
  updateTeamBody,
  updateTeamMemberBody,
  venueIdParams,
} from '../src/modules/teams/teams.schemas.js';

const VENUE_ID = '11111111-1111-4111-8111-111111111111';
const TEAM_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';

describe('team schemas', () => {
  it('trims and accepts a valid create body with the default active flag', () => {
    const result = createTeamBody.safeParse({
      name: '  Security North  ',
      type: 'security',
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      name: 'Security North',
      type: 'security',
      isActive: true,
    });
  });

  it('accepts every supported team type and rejects unknown types', () => {
    for (const type of ['security', 'medical', 'maintenance', 'operations']) {
      expect(createTeamBody.safeParse({ name: 'Team', type }).success).toBe(true);
    }

    expect(createTeamBody.safeParse({ name: 'Team', type: 'stage' }).success).toBe(
      false,
    );
  });

  it('enforces the team name bounds after trimming', () => {
    expect(createTeamBody.safeParse({ name: '   ', type: 'security' }).success).toBe(
      false,
    );
    expect(
      createTeamBody.safeParse({ name: 'a'.repeat(101), type: 'security' }).success,
    ).toBe(false);
    expect(
      createTeamBody.safeParse({ name: 'a'.repeat(100), type: 'security' }).success,
    ).toBe(true);
  });

  it('rejects unknown fields on create and update', () => {
    expect(
      createTeamBody.safeParse({
        name: 'Security North',
        type: 'security',
        venueId: VENUE_ID,
      }).success,
    ).toBe(false);

    expect(
      updateTeamBody.safeParse({ name: 'Security South', capacity: 20 }).success,
    ).toBe(false);
  });

  it('rejects an empty update body and trims update names', () => {
    expect(updateTeamBody.safeParse({}).success).toBe(false);

    const result = updateTeamBody.safeParse({
      name: '  Security South  ',
      isActive: false,
    });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      name: 'Security South',
      isActive: false,
    });
  });

  it('parses list filters, defaults the limit, and enforces the maximum', () => {
    const defaults = listTeamsQuery.safeParse({});
    expect(defaults.success).toBe(true);
    expect(defaults.data.limit).toBe(50);

    const parsed = listTeamsQuery.safeParse({
      type: 'medical',
      active: 'false',
      limit: '200',
      cursor: 'next-page',
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({
      type: 'medical',
      active: false,
      limit: 200,
      cursor: 'next-page',
    });

    expect(listTeamsQuery.safeParse({ limit: '0' }).success).toBe(false);
    expect(listTeamsQuery.safeParse({ limit: '201' }).success).toBe(false);
    expect(listTeamsQuery.safeParse({ type: 'stage' }).success).toBe(false);
    expect(listTeamsQuery.safeParse({ active: 'all' }).success).toBe(false);
    expect(listTeamsQuery.safeParse({ cursor: 'a'.repeat(513) }).success).toBe(false);
    expect(listTeamsQuery.safeParse({ search: 'security' }).success).toBe(false);
  });

  it('validates venue, team and member route parameters', () => {
    expect(venueIdParams.safeParse({ venueId: VENUE_ID }).success).toBe(true);
    expect(venueIdParams.safeParse({ venueId: 'not-a-uuid' }).success).toBe(false);

    expect(
      teamIdParams.safeParse({ venueId: VENUE_ID, teamId: TEAM_ID }).success,
    ).toBe(true);
    expect(
      teamIdParams.safeParse({ venueId: VENUE_ID, teamId: 'not-a-uuid' }).success,
    ).toBe(false);
    expect(
      teamIdParams.safeParse({ venueId: VENUE_ID, teamId: TEAM_ID, extra: true })
        .success,
    ).toBe(false);

    expect(
      teamMemberParams.safeParse({
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: USER_ID,
      }).success,
    ).toBe(true);
    expect(
      teamMemberParams.safeParse({
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: 'not-a-uuid',
      }).success,
    ).toBe(false);
    expect(
      teamMemberParams.safeParse({
        venueId: VENUE_ID,
        teamId: TEAM_ID,
        userId: USER_ID,
        extra: true,
      }).success,
    ).toBe(false);
  });

  it('defaults add-member lead to false and accepts an explicit lead flag', () => {
    const defaults = addTeamMemberBody.safeParse({ userId: USER_ID });
    expect(defaults.success).toBe(true);
    expect(defaults.data).toEqual({ userId: USER_ID, isLead: false });

    const lead = addTeamMemberBody.safeParse({ userId: USER_ID, isLead: true });
    expect(lead.success).toBe(true);
    expect(lead.data).toEqual({ userId: USER_ID, isLead: true });

    expect(addTeamMemberBody.safeParse({ userId: 'not-a-uuid' }).success).toBe(false);
    expect(
      addTeamMemberBody.safeParse({ userId: USER_ID, isLead: 'true' }).success,
    ).toBe(false);
    expect(
      addTeamMemberBody.safeParse({ userId: USER_ID, teamId: TEAM_ID }).success,
    ).toBe(false);
  });

  it('requires a boolean lead flag on member updates', () => {
    expect(updateTeamMemberBody.safeParse({ isLead: true }).success).toBe(true);
    expect(updateTeamMemberBody.safeParse({ isLead: false }).success).toBe(true);
    expect(updateTeamMemberBody.safeParse({}).success).toBe(false);
    expect(updateTeamMemberBody.safeParse({ isLead: 'true' }).success).toBe(false);
    expect(
      updateTeamMemberBody.safeParse({ isLead: true, userId: USER_ID }).success,
    ).toBe(false);
  });
});
