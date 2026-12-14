export function createVenuesController({ venuesService }) {
  return {
    async create(req, res) {
      const venue = await venuesService.createVenue({
        actorId: req.user.id,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(201).json({ venue });
    },

    async list(req, res) {
      const result = await venuesService.listVenues({
        scope: req.venueScope,
        query: req.validatedQuery,
      });

      res.status(200).json(result);
    },

    async get(req, res) {
      const venue = await venuesService.getVenue({
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
      });

      res.status(200).json({ venue });
    },

    async update(req, res) {
      const venue = await venuesService.updateVenue({
        actorId: req.user.id,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(200).json({ venue });
    },
  };
}
