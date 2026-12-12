import { AppError } from '../lib/errors.js';

export function requirePasswordChanged(req, res, next) {
  if (!req.user) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required.'));
    return;
  }

  if (req.user.mustChangePassword) {
    next(new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Password change required.'));
    return;
  }

  next();
}
