export function createTeamsController({ teamsService }) {
  return {
    async create(req, res) {
      const team = await teamsService.createTeam({
        actorId: req.user.id,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(201).json({ team });
    },

    async list(req, res) {
      const result = await teamsService.listTeams({
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        query: req.validatedQuery,
      });

      res.status(200).json(result);
    },

    async get(req, res) {
      const team = await teamsService.getTeam({
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        teamId: req.validatedParams.teamId,
        actorRole: req.user.role,
      });

      res.status(200).json({ team });
    },

    async update(req, res) {
      const team = await teamsService.updateTeam({
        actorId: req.user.id,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        teamId: req.validatedParams.teamId,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(200).json({ team });
    },

    async addMember(req, res) {
      const member = await teamsService.addMember({
        actorId: req.user.id,
        actorRole: req.user.role,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        teamId: req.validatedParams.teamId,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(201).json({ member });
    },

    async updateMember(req, res) {
      const member = await teamsService.updateMember({
        actorId: req.user.id,
        actorRole: req.user.role,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        teamId: req.validatedParams.teamId,
        userId: req.validatedParams.userId,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(200).json({ member });
    },

    async removeMember(req, res) {
      await teamsService.removeMember({
        actorId: req.user.id,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        teamId: req.validatedParams.teamId,
        userId: req.validatedParams.userId,
        ip: req.ip,
      });

      res.status(204).end();
    },
  };
}
