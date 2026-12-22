export function createIncidentsController({ incidentsService }) {
  return {
    async create(req, res) {
      const result = await incidentsService.createIncident({
        actorId: req.user.id,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        idempotencyKey: req.get('Idempotency-Key'),
        input: req.validatedBody,
        ip: req.ip,
      });

      if (result.replayed) {
        res.setHeader('Idempotent-Replayed', 'true');
      }

      res
        .status(result.replayed ? 200 : 201)
        .json({ incident: result.incident });
    },

    async list(req, res) {
      const result = await incidentsService.listIncidents({
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        viewer: { id: req.user.id, role: req.user.role },
        query: req.validatedQuery,
      });

      res.status(200).json(result);
    },

    async get(req, res) {
      const incident = await incidentsService.getIncident({
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        incidentId: req.validatedParams.incidentId,
        viewer: { id: req.user.id, role: req.user.role },
      });

      res.status(200).json({ incident });
    },

    async update(req, res) {
      const incident = await incidentsService.updateIncident({
        actorId: req.user.id,
        actorRole: req.user.role,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        incidentId: req.validatedParams.incidentId,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(200).json({ incident });
    },

    async assign(req, res) {
      const incident = await incidentsService.assignIncident({
        actorId: req.user.id,
        actorRole: req.user.role,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        incidentId: req.validatedParams.incidentId,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(200).json({ incident });
    },

    async transition(req, res) {
      const incident = await incidentsService.transitionIncident({
        actorId: req.user.id,
        actorRole: req.user.role,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        incidentId: req.validatedParams.incidentId,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(200).json({ incident });
    },

    async addComment(req, res) {
      const comment = await incidentsService.addComment({
        actorId: req.user.id,
        actorRole: req.user.role,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        incidentId: req.validatedParams.incidentId,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(201).json({ comment });
    },

    async getTimeline(req, res) {
      const timeline = await incidentsService.getTimeline({
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        incidentId: req.validatedParams.incidentId,
        viewer: { id: req.user.id, role: req.user.role },
      });

      res.status(200).json({ timeline });
    },
  };
}
