import { hasPermission } from '../config/permissions.js';
import { AppError } from '../lib/errors.js';

export function authorize(permission) {
  return function authorizePermission(req, res, next) {
    if (!req.user) {
      next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required.'));
      return;
    }

    if (!hasPermission(req.user.role, permission)) {
      next(
        new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action.'),
      );
      return;
    }

    next();
  };
}
