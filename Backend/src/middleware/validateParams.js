import { AppError } from '../lib/errors.js';

export function validateParams(schema) {
  return function validateParams(req, res, next) {
    const result = schema.safeParse(req.params);

    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.join('.') : 'params',
        message: issue.message,
      }));

      next(new AppError(400, 'VALIDATION_ERROR', 'Invalid request parameters.', details));
      return;
    }

    req.validatedParams = result.data;
    next();
  };
}
