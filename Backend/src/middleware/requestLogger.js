import pinoHttp from 'pino-http';

function minimalRequestLog(req, res, responseTime) {
  return {
    requestId: req.requestId,
    method: req.method,
    url: req.originalUrl,
    statusCode: res.statusCode,
    responseTime,
  };
}

export function requestLogger(logger) {
  return pinoHttp({
    logger,
    genReqId: (req) => req.requestId,
    quietResLogger: true,
    customLogLevel: (_req, res) => {
      if (res.statusCode >= 500) {
        return 'error';
      }
      if (res.statusCode >= 400) {
        return 'warn';
      }
      return 'info';
    },
    customSuccessObject: (req, res, successObject) =>
      minimalRequestLog(req, res, successObject.responseTime),
    customErrorObject: (req, res, _error, errorObject) =>
      minimalRequestLog(req, res, errorObject.responseTime),
    autoLogging: {
      ignore: (req) => req.url?.split('?')[0] === '/health',
    },
  });
}
