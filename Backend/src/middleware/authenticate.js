import { AppError } from '../lib/errors.js';

const BEARER_TOKEN = /^Bearer ([^\s]+)$/i;

function unauthenticated() {
  return new AppError(401, 'UNAUTHENTICATED', 'Authentication required.');
}

export function createAuthenticate({ repository, tokens, secret }) {
  return async function authenticate(req, res, next) {
    let payload;

    try {
      const match = BEARER_TOKEN.exec(req.get('authorization') ?? '');
      if (!match) {
        throw unauthenticated();
      }

      payload = tokens.verifyAccessToken(match[1], secret);
    } catch (_error) {
      next(unauthenticated());
      return;
    }

    if (
      typeof payload?.sub !== 'string' ||
      payload.sub.length === 0 ||
      !Number.isInteger(payload.ver)
    ) {
      next(unauthenticated());
      return;
    }

    const user = await repository.findUserWithVenueIds(payload.sub);
    if (
      !user ||
      !user.isActive ||
      !Number.isInteger(user.tokenVersion) ||
      user.tokenVersion !== payload.ver
    ) {
      next(unauthenticated());
      return;
    }

    req.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      isActive: user.isActive,
      mustChangePassword: user.mustChangePassword,
      tokenVersion: user.tokenVersion,
    };
    req.venueIds = Array.isArray(user.venueIds) ? user.venueIds : [];
    next();
  };
}
