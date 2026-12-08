import pinoHttp from 'pino-http';

export function requestLogger(logger) {
  return pinoHttp({
    logger,
    genReqId: (req) => req.requestId,
    autoLogging: {
      ignore: (req) => req.url?.split('?')[0] === '/health',
    },
  });
}
