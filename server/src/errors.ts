import type { TAppErrorExposure } from '@mosetta/core';
import { TelemetryError } from '@mosetta/telemetry-core';
export { TelemetryError, TelemetryIngestError } from '@mosetta/telemetry-core';
export type { ITelemetryIngestErrorOptions, TTelemetryIngestErrorCode } from '@mosetta/telemetry-core';

export type TTelemetryStorageErrorCode
  = | 'TELEMETRY_STORAGE_ERROR'
    | 'CLICKHOUSE_HTTP_ERROR'
    | 'REMOTE_READ_ERROR';

export interface ITelemetryStorageErrorOptions {
  readonly code?: TTelemetryStorageErrorCode;
  readonly status?: number;
  readonly httpStatus?: number;
  readonly exposure?: TAppErrorExposure;
  readonly publicMessage?: string;
  readonly retryable?: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly parentError?: Error;
}

/** Raised when a telemetry query expression fails lexing, parsing, or semantic validation. */
export class TelemetryQueryError extends TelemetryError {
  readonly offset: number;

  constructor(message: string, offset = 0, parentError?: Error) {
    super({
      appErrorType: 'INVALID_QUERY',
      message,
      status: 400,
      exposure: 'public',
      details: { offset },
      parentError,
    });
    this.offset = offset;
  }
}

/** Raised when a user query exceeds the shared MQL or ClickHouse resource budget. */
export class TelemetryQueryLimitError extends TelemetryError {
  constructor() {
    super({
      appErrorType: 'QUERY_LIMIT_EXCEEDED',
      message: 'Telemetry query exceeded its resource budget. Narrow the time window or add a filter.',
      status: 422,
      exposure: 'public',
    });
  }
}

/** Raised when a remote telemetry backend (ClickHouse or HTTP ingest reader) fails. */
export class TelemetryStorageError extends TelemetryError {
  readonly httpStatus?: number;

  constructor(message: string, options: ITelemetryStorageErrorOptions = {}) {
    super({
      appErrorType: options.code ?? 'TELEMETRY_STORAGE_ERROR',
      message,
      status: options.status ?? 502,
      exposure: options.exposure ?? 'internal',
      publicMessage: options.publicMessage ?? 'Telemetry storage backend failed',
      retryable: options.retryable ?? true,
      details: options.details,
      parentError: options.parentError,
    });
    this.httpStatus = options.httpStatus;
  }

  static clickhouseHttp(status: number, bodySnippet: string): TelemetryStorageError {
    return new TelemetryStorageError(`ClickHouse HTTP ${status}: ${bodySnippet.slice(0, 400)}`, {
      code: 'CLICKHOUSE_HTTP_ERROR',
      status: 502,
      httpStatus: status,
      exposure: 'internal',
      retryable: status >= 500 || status === 429,
    });
  }

  static remoteRead(label: string, status: number): TelemetryStorageError {
    return new TelemetryStorageError(`${label} (${status})`, {
      code: 'REMOTE_READ_ERROR',
      status: 502,
      httpStatus: status,
      exposure: 'internal',
      retryable: status >= 500 || status === 429,
    });
  }
}
