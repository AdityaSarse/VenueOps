import { AppError } from '../lib/errors.js';
import { createVenueScope } from '../lib/venueScope.js';

export function attachVenueScope(req, res, next) {
  if (!req.user) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required.'));
    return;
  }

  const venueIds = Array.isArray(req.venueIds) ? req.venueIds : [];

  try {
    req.venueScope = createVenueScope({ role: req.user.role, venueIds });
  } catch (error) {
    next(error);
    return;
  }

  next();
}
