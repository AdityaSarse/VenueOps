import { AppError } from '../lib/errors.js';

export function validateBody(schema) {
  return function validateBody(req, res, next) {
    const result = schema.safeParse(req.body);

    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.join('.') : 'body',
        message: issue.message,
      }));

      next(new AppError(400, 'VALIDATION_ERROR', 'Invalid request body.', details));
      return;
    }

    req.validatedBody = result.data;
    next();
  };
}
