import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  CORS_ORIGIN: z.string().min(1),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
});

export function loadConfig(source = process.env) {
  const result = schema.safeParse(source);

  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = issue.path.length > 0 ? issue.path.join('.') : 'config';
      return `${name}: ${issue.message}`;
    });

    throw new Error(`Invalid environment configuration:\n- ${problems.join('\n- ')}`);
  }

  return Object.freeze(result.data);
}
