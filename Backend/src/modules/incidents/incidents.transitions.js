export const INCIDENT_STATUSES = Object.freeze([
  'reported',
  'assigned',
  'in_progress',
  'resolved',
  'closed',
  'cancelled',
]);

export const INITIAL_STATUS = 'reported';

export const ASSIGNABLE_FROM_STATUSES = Object.freeze(['reported']);

const ADMIN_MANAGER_ROLES = Object.freeze(['admin', 'manager']);
const ASSIGNED_TEAM_ROLES = Object.freeze(['admin', 'manager', 'responder']);

function transition({
  roles,
  requiresReason = false,
  requiresResolutionNote = false,
  requiresTeam = false,
}) {
  return Object.freeze({
    roles: Object.freeze([...roles]),
    requiresReason,
    requiresResolutionNote,
    requiresTeam,
  });
}

export const INCIDENT_TRANSITIONS = Object.freeze({
  reported: Object.freeze({
    assigned: transition({
      roles: ADMIN_MANAGER_ROLES,
      requiresTeam: true,
    }),
    cancelled: transition({
      roles: ADMIN_MANAGER_ROLES,
      requiresReason: true,
    }),
  }),
  assigned: Object.freeze({
    in_progress: transition({
      roles: ASSIGNED_TEAM_ROLES,
    }),
    cancelled: transition({
      roles: ADMIN_MANAGER_ROLES,
      requiresReason: true,
    }),
  }),
  in_progress: Object.freeze({
    resolved: transition({
      roles: ASSIGNED_TEAM_ROLES,
      requiresResolutionNote: true,
    }),
  }),
  resolved: Object.freeze({
    closed: transition({
      roles: ADMIN_MANAGER_ROLES,
    }),
    in_progress: transition({
      roles: ADMIN_MANAGER_ROLES,
      requiresReason: true,
    }),
  }),
  closed: Object.freeze({}),
  cancelled: Object.freeze({}),
});

export function getTransition(from, to) {
  if (!Object.hasOwn(INCIDENT_TRANSITIONS, from)) {
    return null;
  }

  const transitions = INCIDENT_TRANSITIONS[from];
  if (!Object.hasOwn(transitions, to)) {
    return null;
  }

  return transitions[to];
}

export function canTransition({
  from,
  to,
  role,
  isAssignedTeamMember = false,
} = {}) {
  if (!role) {
    return false;
  }

  const rule = getTransition(from, to);
  if (!rule || !rule.roles.includes(role)) {
    return false;
  }

  if (role === 'admin' || role === 'manager') {
    return true;
  }

  return role === 'responder' && isAssignedTeamMember === true;
}

export function isAssignableStatus(status) {
  return ASSIGNABLE_FROM_STATUSES.includes(status);
}
