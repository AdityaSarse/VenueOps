import {
  getRefreshCookieOptions,
  REFRESH_COOKIE_NAME,
} from '../../lib/tokens.js';

function sessionPayload(session) {
  return {
    accessToken: session.accessToken,
    user: session.user,
  };
}

function clearRefreshCookie(res, config) {
  const { maxAge: _maxAge, ...options } = getRefreshCookieOptions(config.NODE_ENV);
  res.clearCookie(REFRESH_COOKIE_NAME, options);
}

function requestContext(req) {
  return {
    ip: req.ip,
    userAgent: req.get('user-agent') ?? null,
  };
}

export function createAuthController({ authService, config }) {
  return {
    async login(req, res) {
      const { email, password } = req.validatedBody;
      const session = await authService.login({
        email,
        password,
        ...requestContext(req),
      });

      res.cookie(
        REFRESH_COOKIE_NAME,
        session.refreshToken,
        getRefreshCookieOptions(config.NODE_ENV),
      );
      res.status(200).json(sessionPayload(session));
    },

    async refresh(req, res) {
      const session = await authService.refresh({
        refreshToken: req.cookies?.[REFRESH_COOKIE_NAME],
        ...requestContext(req),
      });

      res.cookie(
        REFRESH_COOKIE_NAME,
        session.refreshToken,
        getRefreshCookieOptions(config.NODE_ENV),
      );
      res.status(200).json(sessionPayload(session));
    },

    async logout(req, res) {
      await authService.logout({
        refreshToken: req.cookies?.[REFRESH_COOKIE_NAME],
        ...requestContext(req),
      });

      clearRefreshCookie(res, config);
      res.status(204).end();
    },

    async me(req, res) {
      const user = await authService.me({ userId: req.user.id });
      res.status(200).json(user);
    },

    async changePassword(req, res) {
      const { currentPassword, newPassword } = req.validatedBody;

      await authService.changePassword({
        userId: req.user.id,
        currentPassword,
        newPassword,
        ...requestContext(req),
      });

      clearRefreshCookie(res, config);
      res.status(204).end();
    },
  };
}
