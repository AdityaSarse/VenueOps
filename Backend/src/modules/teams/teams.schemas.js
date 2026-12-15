import { z } from 'zod';

const MAX_TEAM_NAME_LENGTH = 100;
const MAX_CURSOR_LENGTH = 512;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export const TEAM_TYPES = Object.freeze([
  'security',
  'medical',
  'maintenance',
  'operations',
]);

const type = z.enum(TEAM_TYPES);
const name = z.string().trim().min(1).max(MAX_TEAM_NAME_LENGTH);

export const venueIdParams = z
  .object({
    venueId: z.uuid(),
  })
  .strict();

export const teamIdParams = z
  .object({
    venueId: z.uuid(),
    teamId: z.uuid(),
  })
  .strict();

export const teamMemberParams = z
  .object({
    venueId: z.uuid(),
    teamId: z.uuid(),
    userId: z.uuid(),
  })
  .strict();

export const createTeamBody = z
  .object({
    name,
    type,
    isActive: z.boolean().optional().default(true),
  })
  .strict();

export const updateTeamBody = z
  .object({
    name: name.optional(),
    type: type.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required.',
  });

export const listTeamsQuery = z
  .object({
    type: type.optional(),
    active: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
  })
  .strict();

export const addTeamMemberBody = z
  .object({
    userId: z.uuid(),
    isLead: z.boolean().optional().default(false),
  })
  .strict();

export const updateTeamMemberBody = z
  .object({
    isLead: z.boolean(),
  })
  .strict();
