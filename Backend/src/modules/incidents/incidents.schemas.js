import { z } from 'zod';

import { INCIDENT_STATUSES } from './incidents.transitions.js';

const MAX_TITLE_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 4000;
const MAX_COMMENT_LENGTH = 2000;
const MAX_SEARCH_LENGTH = 200;
const MAX_CURSOR_LENGTH = 512;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MIN_IDEMPOTENCY_KEY_LENGTH = 8;
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

export const INCIDENT_TYPES = Object.freeze([
  'fire_safety',
  'equipment',
  'security',
  'medical',
  'maintenance',
]);

export const INCIDENT_SEVERITIES = Object.freeze([
  'low',
  'medium',
  'high',
  'critical',
]);

const status = z.enum(INCIDENT_STATUSES);
const type = z.enum(INCIDENT_TYPES);
const severity = z.enum(INCIDENT_SEVERITIES);
const title = z.string().trim().min(1).max(MAX_TITLE_LENGTH);
const description = z.string().trim().min(1).max(MAX_DESCRIPTION_LENGTH);
const reason = z.string().trim().min(1);
const resolutionNote = z.string().trim().min(1);

export const idempotencyKeyHeader = z
  .string()
  .trim()
  .min(MIN_IDEMPOTENCY_KEY_LENGTH)
  .max(MAX_IDEMPOTENCY_KEY_LENGTH);

export const venueIdParams = z
  .object({
    venueId: z.uuid(),
  })
  .strict();

export const incidentParams = z
  .object({
    venueId: z.uuid(),
    incidentId: z.uuid(),
  })
  .strict();

export const createIncidentBody = z
  .object({
    locationId: z.uuid(),
    type,
    severity,
    title,
    description,
  })
  .strict();

export const listIncidentsQuery = z
  .object({
    status: status.optional(),
    type: type.optional(),
    severity: severity.optional(),
    locationId: z.uuid().optional(),
    teamId: z.uuid().optional(),
    reporterId: z.uuid().optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    q: z.string().trim().min(3).max(MAX_SEARCH_LENGTH).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
  })
  .strict()
  .refine(
    (value) =>
      !value.from ||
      !value.to ||
      Date.parse(value.from) <= Date.parse(value.to),
    {
      message: 'from must be before or equal to to.',
    },
  );

export const updateIncidentBody = z
  .object({
    title: title.optional(),
    description: description.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required.',
  });

export const assignIncidentBody = z
  .object({
    teamId: z.uuid(),
    userId: z.uuid().optional(),
  })
  .strict();

export const transitionIncidentBody = z
  .object({
    to: status,
    reason: reason.optional(),
    resolutionNote: resolutionNote.optional(),
  })
  .strict();

export const createIncidentCommentBody = z
  .object({
    body: z.string().trim().min(1).max(MAX_COMMENT_LENGTH),
  })
  .strict();
