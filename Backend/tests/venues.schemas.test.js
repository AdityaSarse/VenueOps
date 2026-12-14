import { describe, expect, it } from 'vitest';

import {
  createVenueBody,
  listVenuesQuery,
  updateVenueBody,
  venueIdParams,
} from '../src/modules/venues/venues.schemas.js';

const VENUE_ID = '11111111-1111-4111-8111-111111111111';

describe('venue schemas', () => {
  it('trims and accepts a valid create body with the default active flag', () => {
    const result = createVenueBody.safeParse({
      name: '  Stadium Alpha  ',
      address: '  1 Alpha Way  ',
      timezone: '  Asia/Kolkata  ',
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      name: 'Stadium Alpha',
      address: '1 Alpha Way',
      timezone: 'Asia/Kolkata',
      isActive: true,
    });
  });

  it('allows a null address and rejects an overly long address', () => {
    expect(
      createVenueBody.safeParse({
        name: 'Arena',
        address: null,
        timezone: 'UTC',
      }).success,
    ).toBe(true);

    expect(
      createVenueBody.safeParse({
        name: 'Arena',
        address: 'a'.repeat(301),
        timezone: 'UTC',
      }).success,
    ).toBe(false);
  });

  it('enforces the venue name bounds after trimming', () => {
    expect(
      createVenueBody.safeParse({ name: '   ', timezone: 'UTC' }).success,
    ).toBe(false);
    expect(
      createVenueBody.safeParse({
        name: 'a'.repeat(121),
        timezone: 'UTC',
      }).success,
    ).toBe(false);
    expect(
      createVenueBody.safeParse({
        name: 'a'.repeat(120),
        timezone: 'UTC',
      }).success,
    ).toBe(true);
  });

  it('accepts IANA time zones and rejects unknown ones', () => {
    expect(
      createVenueBody.safeParse({ name: 'Arena', timezone: 'Asia/Kolkata' }).success,
    ).toBe(true);
    expect(
      createVenueBody.safeParse({ name: 'Arena', timezone: 'UTC' }).success,
    ).toBe(true);
    expect(
      createVenueBody.safeParse({ name: 'Arena', timezone: 'Not/AZone' }).success,
    ).toBe(false);
  });

  it('rejects unknown fields on create and update', () => {
    expect(
      createVenueBody.safeParse({
        name: 'Arena',
        timezone: 'UTC',
        capacity: 50000,
      }).success,
    ).toBe(false);

    expect(
      updateVenueBody.safeParse({ name: 'Arena', capacity: 50000 }).success,
    ).toBe(false);
  });

  it('rejects an empty update body and accepts null to clear an address', () => {
    expect(updateVenueBody.safeParse({}).success).toBe(false);
    expect(updateVenueBody.safeParse({ address: null }).success).toBe(true);
  });

  it('parses list filters, defaults the limit, and enforces the maximum', () => {
    const defaults = listVenuesQuery.safeParse({});
    expect(defaults.success).toBe(true);
    expect(defaults.data.limit).toBe(50);

    const parsed = listVenuesQuery.safeParse({
      active: 'false',
      search: '  alpha  ',
      limit: '200',
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({
      active: false,
      search: 'alpha',
      limit: 200,
    });

    expect(listVenuesQuery.safeParse({ limit: '0' }).success).toBe(false);
    expect(listVenuesQuery.safeParse({ limit: '201' }).success).toBe(false);
    expect(listVenuesQuery.safeParse({ unknown: 'value' }).success).toBe(false);
  });

  it('validates the venue id parameter', () => {
    expect(venueIdParams.safeParse({ venueId: VENUE_ID }).success).toBe(true);
    expect(venueIdParams.safeParse({ venueId: 'not-a-uuid' }).success).toBe(false);
    expect(venueIdParams.safeParse({ venueId: VENUE_ID, extra: true }).success).toBe(
      false,
    );
  });
});
