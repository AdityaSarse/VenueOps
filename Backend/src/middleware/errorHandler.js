import { AppError, errorBody } from '../lib/errors.js';

function isBodyParserError(error, type) {
  return Boolean(error) && error.type === type;
}

export function errorHandler(logger) {
  return function handleError(error, req, res, next) {
    if (res.headersSent) {
      next(error);
      return;
    }

    const requestId = req.requestId;

    if (error instanceof AppError) {
      const retryAfterSeconds = error.details?.retryAfterSeconds;
      if (error.status === 429 && Number.isFinite(retryAfterSeconds)) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil(retryAfterSeconds))));
      }

      res.status(error.status).json(
        errorBody({
          code: error.code,
          message: error.message,
          requestId,
          details: error.details,
        }),
      );
      return;
    }

    if (isBodyParserError(error, 'entity.parse.failed')) {
      res.status(400).json(
        errorBody({ code: 'INVALID_JSON', message: 'Invalid JSON body', requestId }),
      );
      return;
    }

    if (isBodyParserError(error, 'entity.too.large')) {
      res.status(413).json(
        errorBody({ code: 'PAYLOAD_TOO_LARGE', message: 'Payload too large', requestId }),
      );
      return;
    }

    logger.error(
      {
        requestId,
        err: { name: error?.name, message: error?.message },
      },
      'Unhandled error',
    );

    res.status(500).json(
      errorBody({ code: 'INTERNAL_ERROR', message: 'Internal server error', requestId }),
    );
  };
}
