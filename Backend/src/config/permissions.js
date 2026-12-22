export const ROLES = Object.freeze(['admin', 'manager', 'responder', 'reporter']);
export const PUBLIC = 'public';

function roles(...allowed) {
  return Object.freeze(allowed);
}

export const PERMISSION_MATRIX = Object.freeze({
  'users:manage': roles('admin'),
  'venues:manage': roles('admin'),
  'venues:view': roles('admin', 'manager', 'responder', 'reporter'),
  'incidents:report': roles('admin', 'manager', 'responder', 'reporter'),
  'incidents:view': roles('admin', 'manager', 'responder', 'reporter'),
  'incidents:manage': roles('admin', 'manager', 'responder'),
  'incidents:assign': roles('admin', 'manager'),
  'incidents:acknowledge': roles('manager', 'responder'),
  'incidents:close': roles('admin', 'manager'),
  'analytics:view': roles('admin', 'manager'),
  'audit:view_all': roles('admin'),
  'audit:view_incidents': roles('admin', 'manager'),
  'auth:self': roles('admin', 'manager', 'responder', 'reporter'),
});

export function hasPermission(role, permission) {
  return PERMISSION_MATRIX[permission]?.includes(role) ?? false;
}

export function isKnownPermission(permission) {
  return permission === PUBLIC || Object.hasOwn(PERMISSION_MATRIX, permission);
}
