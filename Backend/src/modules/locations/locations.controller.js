export function createLocationsController({ locationsService }) {
  return {
    async create(req, res) {
      const location = await locationsService.createLocation({
        actorId: req.user.id,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(201).json({ location });
    },

    async list(req, res) {
      const result = await locationsService.listLocations({
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        query: req.validatedQuery,
      });

      res.status(200).json(result);
    },

    async get(req, res) {
      const location = await locationsService.getLocation({
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        locationId: req.validatedParams.locationId,
      });

      res.status(200).json({ location });
    },

    async update(req, res) {
      const location = await locationsService.updateLocation({
        actorId: req.user.id,
        scope: req.venueScope,
        venueId: req.validatedParams.venueId,
        locationId: req.validatedParams.locationId,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(200).json({ location });
    },
  };
}
