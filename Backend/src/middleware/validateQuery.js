import { AppError } from '../lib/errors.js';

export function validateQuery(schema) {
  return function validateQuery(req, res, next) {
    const result = schema.safeParse(req.query);

    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.join('.') : 'query',
        message: issue.message,
      }));

      next(new AppError(400, 'VALIDATION_ERROR', 'Invalid query parameters.', details));
      return;
    }

    req.validatedQuery = result.data;
    next();
  };
}
