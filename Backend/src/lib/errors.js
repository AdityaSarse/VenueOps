export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export function errorBody({ code, message, requestId, details }) {
  const error = { code, message, requestId };
  if (details !== undefined) {
    error.details = details;
  }
  return { error };
}
