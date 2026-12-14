import { z } from 'zod';

import { ROLES } from '../../config/permissions.js';

const MAX_NAME_LENGTH = 200;
const MAX_EMAIL_LENGTH = 254;
const MAX_VENUES = 100;
const MAX_SEARCH_LENGTH = 200;
const MAX_CURSOR_LENGTH = 512;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const role = z.enum(ROLES);
const venueIds = z.array(z.uuid()).max(MAX_VENUES);

function normalizeEmail(email) {
  return email.trim().toLowerCase();
}

export const userIdParams = z
  .object({
    id: z.uuid(),
  })
  .strict();

export const createUserBody = z
  .object({
    name: z.string().trim().min(1).max(MAX_NAME_LENGTH),
    email: z.email().max(MAX_EMAIL_LENGTH).transform(normalizeEmail),
    role,
    venueIds: venueIds.default([]),
  })
  .strict()
  .refine((value) => value.role === 'admin' || value.venueIds.length > 0, {
    message: 'At least one venue is required for non-admin users.',
    path: ['venueIds'],
  });

export const updateUserBody = z
  .object({
    name: z.string().trim().min(1).max(MAX_NAME_LENGTH).optional(),
    role: role.optional(),
    venueIds: venueIds.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required.',
  });

export const listUsersQuery = z
  .object({
    role: role.optional(),
    venueId: z.uuid().optional(),
    isActive: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    search: z.string().trim().min(1).max(MAX_SEARCH_LENGTH).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
  })
  .strict();
