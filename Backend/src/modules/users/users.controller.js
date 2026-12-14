export function createUsersController({ usersService }) {
  return {
    async create(req, res) {
      const result = await usersService.createUser({
        actorId: req.user.id,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(201).json(result);
    },

    async list(req, res) {
      const result = await usersService.listUsers({
        query: req.validatedQuery,
      });

      res.status(200).json(result);
    },

    async get(req, res) {
      const user = await usersService.getUser({
        userId: req.validatedParams.id,
      });

      res.status(200).json({ user });
    },

    async update(req, res) {
      const user = await usersService.updateUser({
        actorId: req.user.id,
        userId: req.validatedParams.id,
        input: req.validatedBody,
        ip: req.ip,
      });

      res.status(200).json({ user });
    },

    async resetPassword(req, res) {
      const result = await usersService.resetPassword({
        actorId: req.user.id,
        userId: req.validatedParams.id,
        ip: req.ip,
      });

      res.status(200).json(result);
    },
  };
}
