export function createHealthController(healthService) {
  return {
    async check(req, res) {
      const result = await healthService.check(req.requestId);
      const statusCode = result.status === 'ok' ? 200 : 503;
      res.status(statusCode).json(result);
    },
  };
}
