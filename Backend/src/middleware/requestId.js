import { randomUUID } from 'node:crypto';

const VALID_REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

export function requestIdMiddleware(req, res, next) {
  const incoming = req.get('x-request-id');
  const id =
    typeof incoming === 'string' && VALID_REQUEST_ID.test(incoming) ? incoming : randomUUID();

  req.requestId = id;
  res.setHeader('x-request-id', id);
  next();
}
