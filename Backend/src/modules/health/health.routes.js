import { PUBLIC } from '../../config/permissions.js';

export const healthRouteDefinition = Object.freeze({
  method: 'get',
  path: '/health',
  auth: 'none',
  permission: PUBLIC,
});

export function createHealthHandler({ healthController }) {
  return healthController.check;
}
