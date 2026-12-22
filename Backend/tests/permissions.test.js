import { describe, expect, it } from 'vitest';

import {
  PERMISSION_MATRIX,
  PUBLIC,
  ROLES,
  hasPermission,
  isKnownPermission,
} from '../src/config/permissions.js';

const expectedMatrix = {
  'users:manage': ['admin'],
  'venues:manage': ['admin'],
  'venues:view': ['admin', 'manager', 'responder', 'reporter'],
  'incidents:report': ['admin', 'manager', 'responder', 'reporter'],
  'incidents:view': ['admin', 'manager', 'responder', 'reporter'],
  'incidents:manage': ['admin', 'manager', 'responder'],
  'incidents:assign': ['admin', 'manager'],
  'incidents:acknowledge': ['manager', 'responder'],
  'incidents:close': ['admin', 'manager'],
  'analytics:view': ['admin', 'manager'],
  'audit:view_all': ['admin'],
  'audit:view_incidents': ['admin', 'manager'],
  'auth:self': ['admin', 'manager', 'responder', 'reporter'],
};

describe('permission matrix', () => {
  it('matches the PRD matrix', () => {
    expect(PERMISSION_MATRIX).toEqual(expectedMatrix);
  });

  it('limits incident management to admins, managers and responders', () => {
    expect(hasPermission('admin', 'incidents:manage')).toBe(true);
    expect(hasPermission('manager', 'incidents:manage')).toBe(true);
    expect(hasPermission('responder', 'incidents:manage')).toBe(true);
    expect(hasPermission('reporter', 'incidents:manage')).toBe(false);
  });

  it('keeps audit read permissions split', () => {
    expect(hasPermission('admin', 'audit:view_all')).toBe(true);
    expect(hasPermission('manager', 'audit:view_all')).toBe(false);
    expect(hasPermission('admin', 'audit:view_incidents')).toBe(true);
    expect(hasPermission('manager', 'audit:view_incidents')).toBe(true);
    expect(hasPermission('responder', 'audit:view_incidents')).toBe(false);
  });

  it('does not let admin acknowledge incidents', () => {
    expect(hasPermission('admin', 'incidents:acknowledge')).toBe(false);
    expect(hasPermission('manager', 'incidents:acknowledge')).toBe(true);
    expect(hasPermission('responder', 'incidents:acknowledge')).toBe(true);
  });

  it('returns false for unknown roles and permissions', () => {
    expect(hasPermission('owner', 'users:manage')).toBe(false);
    expect(hasPermission('admin', 'users:delete')).toBe(false);
    expect(hasPermission('admin', PUBLIC)).toBe(false);
  });

  it('freezes the matrix and role lists', () => {
    expect(Object.isFrozen(ROLES)).toBe(true);
    expect(Object.isFrozen(PERMISSION_MATRIX)).toBe(true);
    for (const value of Object.values(PERMISSION_MATRIX)) {
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  it('recognizes matrix permissions and the public sentinel', () => {
    expect(isKnownPermission(PUBLIC)).toBe(true);
    for (const permission of Object.keys(PERMISSION_MATRIX)) {
      expect(isKnownPermission(permission)).toBe(true);
    }
    expect(isKnownPermission('audit:view')).toBe(false);
    expect(isKnownPermission('')).toBe(false);
  });
});
