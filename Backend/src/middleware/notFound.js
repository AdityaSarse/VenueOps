import { AppError } from '../lib/errors.js';

export function notFound(req, res, next) {
  next(new AppError(404, 'NOT_FOUND', 'Not found'));
}
