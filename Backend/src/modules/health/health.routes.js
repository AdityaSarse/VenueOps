import { Router } from 'express';

export function createHealthRouter(healthController) {
  const router = Router();
  router.get('/', healthController.check);
  return router;
}
