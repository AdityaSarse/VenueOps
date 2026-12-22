import { describe, expect, it } from 'vitest';

import {
  ASSIGNABLE_FROM_STATUSES,
  INCIDENT_STATUSES,
  INCIDENT_TRANSITIONS,
  INITIAL_STATUS,
  canTransition,
  getTransition,
  isAssignableStatus,
} from '../src/modules/incidents/incidents.transitions.js';

const ADMIN_MANAGER = ['admin', 'manager'];
const ASSIGNED_TEAM = ['admin', 'manager', 'responder'];

const TRANSITION_PAIRS = [
  ['reported', 'assigned'],
  ['reported', 'cancelled'],
  ['assigned', 'in_progress'],
  ['assigned', 'cancelled'],
  ['in_progress', 'resolved'],
  ['resolved', 'closed'],
  ['resolved', 'in_progress'],
];

const EXPECTED_TRANSITIONS = {
  reported: {
    assigned: {
      roles: ADMIN_MANAGER,
      requiresReason: false,
      requiresResolutionNote: false,
      requiresTeam: true,
    },
    cancelled: {
      roles: ADMIN_MANAGER,
      requiresReason: true,
      requiresResolutionNote: false,
      requiresTeam: false,
    },
  },
  assigned: {
    in_progress: {
      roles: ASSIGNED_TEAM,
      requiresReason: false,
      requiresResolutionNote: false,
      requiresTeam: false,
    },
    cancelled: {
      roles: ADMIN_MANAGER,
      requiresReason: true,
      requiresResolutionNote: false,
      requiresTeam: false,
    },
  },
  in_progress: {
    resolved: {
      roles: ASSIGNED_TEAM,
      requiresReason: false,
      requiresResolutionNote: true,
      requiresTeam: false,
    },
  },
  resolved: {
    closed: {
      roles: ADMIN_MANAGER,
      requiresReason: false,
      requiresResolutionNote: false,
      requiresTeam: false,
    },
    in_progress: {
      roles: ADMIN_MANAGER,
      requiresReason: true,
      requiresResolutionNote: false,
      requiresTeam: false,
    },
  },
  closed: {},
  cancelled: {},
};

describe('incident transitions', () => {
  it('matches the PRD 03 section 5 transition table', () => {
    expect(INCIDENT_TRANSITIONS).toEqual(EXPECTED_TRANSITIONS);
  });

  it('exports the status list and initial status', () => {
    expect(INCIDENT_STATUSES).toEqual([
      'reported',
      'assigned',
      'in_progress',
      'resolved',
      'closed',
      'cancelled',
    ]);
    expect(INITIAL_STATUS).toBe('reported');
  });

  it('deep-freezes the table, entries, and roles', () => {
    expect(Object.isFrozen(INCIDENT_STATUSES)).toBe(true);
    expect(Object.isFrozen(ASSIGNABLE_FROM_STATUSES)).toBe(true);
    expect(Object.isFrozen(INCIDENT_TRANSITIONS)).toBe(true);

    for (const targets of Object.values(INCIDENT_TRANSITIONS)) {
      expect(Object.isFrozen(targets)).toBe(true);
      for (const rule of Object.values(targets)) {
        expect(Object.isFrozen(rule)).toBe(true);
        expect(Object.isFrozen(rule.roles)).toBe(true);
      }
    }
  });

  it('returns null for unknown transitions', () => {
    expect(getTransition('reported', 'in_progress')).toBeNull();
    expect(getTransition('closed', 'reported')).toBeNull();
    expect(getTransition('cancelled', 'in_progress')).toBeNull();
    expect(getTransition('__proto__', 'reported')).toBeNull();
  });

  it('marks reason, resolution note, and team requirements', () => {
    expect(getTransition('reported', 'cancelled').requiresReason).toBe(true);
    expect(getTransition('assigned', 'cancelled').requiresReason).toBe(true);
    expect(getTransition('resolved', 'in_progress').requiresReason).toBe(true);
    expect(getTransition('in_progress', 'resolved').requiresResolutionNote).toBe(
      true
    );
    expect(getTransition('reported', 'assigned').requiresTeam).toBe(true);
  });

  it('allows assignment only from reported', () => {
    expect(ASSIGNABLE_FROM_STATUSES).toEqual(['reported']);

    for (const status of INCIDENT_STATUSES) {
      expect(isAssignableStatus(status)).toBe(status === 'reported');
    }
    expect(isAssignableStatus('unknown')).toBe(false);
  });

  it('allows admins and managers on every transition without team membership', () => {
    for (const [from, to] of TRANSITION_PAIRS) {
      for (const role of ['admin', 'manager']) {
        expect(
          canTransition({
            from,
            to,
            role,
            isAssignedTeamMember: false,
          })
        ).toBe(true);
      }
    }
  });

  it('allows responders only on assigned-team transitions with membership', () => {
    const allowed = new Set(['assigned->in_progress', 'in_progress->resolved']);

    for (const [from, to] of TRANSITION_PAIRS) {
      expect(
        canTransition({
          from,
          to,
          role: 'responder',
          isAssignedTeamMember: true,
        })
      ).toBe(allowed.has(`${from}->${to}`));
      expect(
        canTransition({
          from,
          to,
          role: 'responder',
          isAssignedTeamMember: false,
        })
      ).toBe(false);
    }
  });

  it('rejects missing roles and unknown status pairs', () => {
    expect(canTransition()).toBe(false);
    expect(canTransition({})).toBe(false);

    for (const [from, to] of TRANSITION_PAIRS) {
      expect(canTransition({ from, to })).toBe(false);
      expect(canTransition({ from, to, role: undefined })).toBe(false);
      expect(canTransition({ from, to, role: null })).toBe(false);
    }

    expect(
      canTransition({
        from: 'reported',
        to: 'in_progress',
        role: 'admin',
      })
    ).toBe(false);
    expect(
      canTransition({
        from: 'closed',
        to: 'reported',
        role: 'admin',
      })
    ).toBe(false);
    expect(
      canTransition({
        from: 'cancelled',
        to: 'in_progress',
        role: 'admin',
      })
    ).toBe(false);
    expect(
      canTransition({
        from: '__proto__',
        to: 'reported',
        role: 'admin',
      })
    ).toBe(false);
  });

  for (const [from, to] of TRANSITION_PAIRS) {
    it(`rejects reporter for ${from} -> ${to}`, () => {
      expect(
        canTransition({
          from,
          to,
          role: 'reporter',
          isAssignedTeamMember: true,
        })
      ).toBe(false);
    });

    it(`rejects unknown role for ${from} -> ${to}`, () => {
      expect(
        canTransition({
          from,
          to,
          role: 'owner',
          isAssignedTeamMember: true,
        })
      ).toBe(false);
    });
  }
});
