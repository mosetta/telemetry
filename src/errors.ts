import { AppError } from '@mosetta/core';

export class TelemetryRequestError extends AppError {
  constructor(message: string, status = 502, appErrorType = 'TELEMETRY_REQUEST_ERROR') {
    super({ appErrorType, message, status, exposure: 'public', retryable: status >= 500 || status === 429 });
  }
}
