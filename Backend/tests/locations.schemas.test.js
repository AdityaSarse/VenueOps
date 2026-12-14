import { describe, expect, it } from 'vitest';

import {
  createLocationBody,
  listLocationsQuery,
  locationIdParams,
  updateLocationBody,
  venueIdParams,
} from '../src/modules/locations/locations.schemas.js';

const VENUE_ID = '11111111-1111-4111-8111-111111111111';
const LOCATION_ID = '22222222-2222-4222-8222-222222222222';

describe('location schemas', () => {
  it('trims and accepts a valid create body with the default active flag', () => {
    const result = createLocationBody.safeParse({
      name: '  Gate 1  ',
      kind: 'gate',
      parentId: LOCATION_ID,
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      name: 'Gate 1',
      kind: 'gate',
      parentId: LOCATION_ID,
      isActive: true,
    });
  });

  it('accepts a null or omitted parent for a root location', () => {
    expect(
      createLocationBody.safeParse({
        name: 'Main Area',
        kind: 'area',
        parentId: null,
      }).success,
    ).toBe(true);

    expect(
      createLocationBody.safeParse({
        name: 'Main Area',
        kind: 'area',
      }).success,
    ).toBe(true);
  });

  it('enforces location name bounds after trimming', () => {
    expect(
      createLocationBody.safeParse({ name: '   ', kind: 'other' }).success,
    ).toBe(false);
    expect(
      createLocationBody.safeParse({
        name: 'a'.repeat(101),
        kind: 'other',
      }).success,
    ).toBe(false);
    expect(
      createLocationBody.safeParse({
        name: 'a'.repeat(100),
        kind: 'other',
      }).success,
    ).toBe(true);
  });

  it('accepts only the supported location kinds', () => {
    for (const kind of [
      'area',
      'gate',
      'stand',
      'concourse',
      'food_court',
      'room',
      'parking',
      'other',
    ]) {
      expect(
        createLocationBody.safeParse({ name: 'Location', kind }).success,
      ).toBe(true);
    }

    expect(
      createLocationBody.safeParse({ name: 'Location', kind: 'stage' }).success,
    ).toBe(false);
  });

  it('rejects unknown fields on create and update', () => {
    expect(
      createLocationBody.safeParse({
        name: 'Gate 1',
        kind: 'gate',
        capacity: 100,
      }).success,
    ).toBe(false);

    expect(
      updateLocationBody.safeParse({ name: 'Gate 2', capacity: 100 }).success,
    ).toBe(false);
  });

  it('rejects an empty update body and accepts null to move to the root', () => {
    expect(updateLocationBody.safeParse({}).success).toBe(false);
    expect(updateLocationBody.safeParse({ parentId: null }).success).toBe(true);
  });

  it('parses list filters and rejects unknown query fields', () => {
    const parsed = listLocationsQuery.safeParse({
      active: 'false',
      kind: 'food_court',
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({
      active: false,
      kind: 'food_court',
    });

    expect(listLocationsQuery.safeParse({ active: 'all' }).success).toBe(false);
    expect(listLocationsQuery.safeParse({ kind: 'stage' }).success).toBe(false);
    expect(listLocationsQuery.safeParse({ search: 'gate' }).success).toBe(false);
  });

  it('validates venue and location route parameters', () => {
    expect(venueIdParams.safeParse({ venueId: VENUE_ID }).success).toBe(true);
    expect(venueIdParams.safeParse({ venueId: 'not-a-uuid' }).success).toBe(false);

    expect(
      locationIdParams.safeParse({
        venueId: VENUE_ID,
        locationId: LOCATION_ID,
      }).success,
    ).toBe(true);
    expect(
      locationIdParams.safeParse({
        venueId: VENUE_ID,
        locationId: 'not-a-uuid',
      }).success,
    ).toBe(false);
    expect(
      locationIdParams.safeParse({
        venueId: VENUE_ID,
        locationId: LOCATION_ID,
        extra: true,
      }).success,
    ).toBe(false);
  });
});
