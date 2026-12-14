import { z } from 'zod';

const MAX_VENUE_NAME_LENGTH = 120;
const MAX_ADDRESS_LENGTH = 300;
const MAX_TIMEZONE_LENGTH = 100;
const MAX_SEARCH_LENGTH = 200;
const MAX_CURSOR_LENGTH = 512;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function isValidIanaTimeZone(value) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const name = z.string().trim().min(1).max(MAX_VENUE_NAME_LENGTH);
const address = z.string().trim().max(MAX_ADDRESS_LENGTH);
const timezone = z
  .string()
  .trim()
  .min(1)
  .max(MAX_TIMEZONE_LENGTH)
  .refine(isValidIanaTimeZone, { message: 'Invalid IANA time zone.' });

export const venueIdParams = z
  .object({
    venueId: z.uuid(),
  })
  .strict();

export const createVenueBody = z
  .object({
    name,
    address: address.nullable().optional(),
    timezone,
    isActive: z.boolean().optional().default(true),
  })
  .strict();

export const updateVenueBody = z
  .object({
    name: name.optional(),
    address: address.nullable().optional(),
    timezone: timezone.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required.',
  });

export const listVenuesQuery = z
  .object({
    active: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    search: z.string().trim().min(1).max(MAX_SEARCH_LENGTH).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
  })
  .strict();
