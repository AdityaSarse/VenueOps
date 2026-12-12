import { PUBLIC } from '../../config/permissions.js';
import { validateBody } from '../../middleware/validateBody.js';
import { changePasswordBody, loginBody } from './auth.schemas.js';

export const authRouteDefinitions = Object.freeze([
  {
    method: 'post',
    path: '/auth/login',
    auth: 'none',
    permission: PUBLIC,
    noStore: true,
    middleware: [validateBody(loginBody)],
    handler: ({ authController }) => authController.login,
  },
  {
    method: 'post',
    path: '/auth/refresh',
    auth: 'none',
    permission: PUBLIC,
    noStore: true,
    handler: ({ authController }) => authController.refresh,
  },
  {
    method: 'post',
    path: '/auth/logout',
    auth: 'none',
    permission: PUBLIC,
    noStore: true,
    handler: ({ authController }) => authController.logout,
  },
  {
    method: 'get',
    path: '/auth/me',
    auth: 'bearer',
    permission: 'auth:self',
    noStore: true,
    passwordChangeExempt: true,
    handler: ({ authController }) => authController.me,
  },
  {
    method: 'post',
    path: '/auth/change-password',
    auth: 'bearer',
    permission: 'auth:self',
    noStore: true,
    passwordChangeExempt: true,
    middleware: [validateBody(changePasswordBody)],
    handler: ({ authController }) => authController.changePassword,
  },
]);
