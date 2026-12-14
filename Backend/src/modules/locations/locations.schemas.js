import { z } from 'zod';

const MAX_LOCATION_NAME_LENGTH = 100;

export const LOCATION_KINDS = Object.freeze([
  'area',
  'gate',
  'stand',
  'concourse',
  'food_court',
  'room',
  'parking',
  'other',
]);

const kind = z.enum(LOCATION_KINDS);
const name = z.string().trim().min(1).max(MAX_LOCATION_NAME_LENGTH);

export const venueIdParams = z
  .object({
    venueId: z.uuid(),
  })
  .strict();

export const locationIdParams = z
  .object({
    venueId: z.uuid(),
    locationId: z.uuid(),
  })
  .strict();

export const createLocationBody = z
  .object({
    name,
    kind,
    parentId: z.uuid().nullable().optional(),
    isActive: z.boolean().optional().default(true),
  })
  .strict();

export const updateLocationBody = z
  .object({
    name: name.optional(),
    kind: kind.optional(),
    parentId: z.uuid().nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required.',
  });

export const listLocationsQuery = z
  .object({
    active: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    kind: kind.optional(),
  })
  .strict();
