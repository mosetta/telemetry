import { AppError } from '@mosetta/core';
import { TelemetryQueryError, TelemetryStorageError } from './errors';
import { INGEST_SECRET_HEADER } from './ingestAuth';
import type { ITelemetryMqlReader } from './queryEngine';
import type { ITelemetryMqlBatchRequest, ITelemetryMqlBatchResult } from './queryMqlTypes';
import type { ITelemetryEventSchema } from './schema';
import type {
  IAggregateQuery,
  IAggregateResult,
  IPipelineQuery,
  IPipelineResult,
  ISymbolicatedStackRecord,
  ITelemetryQuery,
  ITelemetryQueryResult,
} from './types';

export interface IHttpTelemetryReaderOptions {
  readonly ingestUrl: string;
  readonly secret: string;
  readonly fetchImpl?: typeof fetch;
}

export interface ITelemetryReader extends ITelemetryMqlReader {
  pipeline(q: IPipelineQuery): Promise<IPipelineResult>;
  tail?(projectId: string, signal?: AbortSignal, q?: string): Promise<Response>;
  syncSchema?(projectId: string, events: readonly ITelemetryEventSchema[], schemaHash: string): Promise<void>;
  putSymbolicated?(records: readonly ISymbolicatedStackRecord[]): Promise<void>;
}

const STRING_QUERY_FIELDS: ReadonlyArray<keyof ITelemetryQuery> = [
  'from',
  'to',
  'q',
  'traceId',
  'route',
  'name',
  'stage',
  'kind',
  'level',
  'tileName',
  'errorFingerprint',
  'search',
];

function appendQueryParams(url: URL, q: ITelemetryQuery): void {
  url.searchParams.set('projectId', q.projectId);
  for (const field of STRING_QUERY_FIELDS) {
    const val = q[field];
    if (typeof val === 'string' && val) url.searchParams.set(field, val);
  }
  if (q.limit !== undefined) url.searchParams.set('limit', String(q.limit));
  if (q.offset !== undefined) url.searchParams.set('offset', String(q.offset));
  for (const f of q.attrFilters ?? []) {
    url.searchParams.set(`attr.${f.key}`, f.value);
  }
}

async function throwForErrorResponse(res: Response, fallbackLabel: string): Promise<never> {
  if (res.status === 400) {
    try {
      const body = await res.json() as { error?: { code?: string; message?: string; offset?: number } };
      if (body?.error?.code === 'INVALID_QUERY') {
        throw new TelemetryQueryError(body.error.message ?? 'Invalid telemetry query', Number(body.error.offset ?? 0));
      }
    } catch (err) {
      if (AppError.isAppError<TelemetryQueryError>(err, 'INVALID_QUERY')) throw err;
      // fallback: non-JSON or unrecognized 400 payload falls through to TelemetryStorageError
    }
  }
  throw TelemetryStorageError.remoteRead(fallbackLabel, res.status);
}

/** HTTP client used by project hosts to read telemetry queries, pipeline graphs, aggregates, and live tail from telemetry-ingest. */
export class HttpTelemetryReader implements ITelemetryReader {
  private readonly baseUrl: string;

  private readonly secret: string;

  private readonly fetchImpl: typeof fetch;

  constructor(options: IHttpTelemetryReaderOptions) {
    this.baseUrl = options.ingestUrl.replace(/\/+$/, '');
    this.secret = options.secret;
    this.fetchImpl = (options.fetchImpl ?? fetch).bind(globalThis);
  }

  async query(q: ITelemetryQuery): Promise<ITelemetryQueryResult> {
    const url = new URL(`${this.baseUrl}/v1/query`);
    appendQueryParams(url, q);
    const res = await this.fetchImpl(url.toString(), {
      headers: { [INGEST_SECRET_HEADER]: this.secret },
    });
    if (!res.ok) await throwForErrorResponse(res, 'Telemetry query failed');
    return await res.json() as ITelemetryQueryResult;
  }

  async queryBatch(request: ITelemetryMqlBatchRequest): Promise<ITelemetryMqlBatchResult> {
    const { signal, ...body } = request;
    const deadline = AbortSignal.timeout(15_000);
    const res = await this.fetchImpl(`${this.baseUrl}/v1/query`, {
      method: 'POST',
      headers: { [INGEST_SECRET_HEADER]: this.secret, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!res.ok) await throwForErrorResponse(res, 'Telemetry batch query failed');
    return await res.json() as ITelemetryMqlBatchResult;
  }

  async pipeline(q: IPipelineQuery): Promise<IPipelineResult> {
    const url = new URL(`${this.baseUrl}/v1/pipeline`);
    url.searchParams.set('projectId', q.projectId);
    if (q.from) url.searchParams.set('from', q.from);
    if (q.to) url.searchParams.set('to', q.to);
    if (q.q) url.searchParams.set('q', q.q);
    if (q.route) url.searchParams.set('route', q.route);
    for (const f of q.attrFilters ?? []) {
      url.searchParams.set(`attr.${f.key}`, f.value);
    }
    const res = await this.fetchImpl(url.toString(), {
      headers: { [INGEST_SECRET_HEADER]: this.secret },
    });
    if (!res.ok) await throwForErrorResponse(res, 'Telemetry pipeline query failed');
    return await res.json() as IPipelineResult;
  }

  async aggregate(q: IAggregateQuery): Promise<IAggregateResult> {
    const url = new URL(`${this.baseUrl}/v1/aggregate`);
    url.searchParams.set('projectId', q.projectId);
    if (q.from) url.searchParams.set('from', q.from);
    if (q.to) url.searchParams.set('to', q.to);
    url.searchParams.set('q', q.q);
    const res = await this.fetchImpl(url.toString(), {
      headers: { [INGEST_SECRET_HEADER]: this.secret },
    });
    if (!res.ok) await throwForErrorResponse(res, 'Telemetry aggregate query failed');
    return await res.json() as IAggregateResult;
  }

  async tail(projectId: string, signal?: AbortSignal, q?: string): Promise<Response> {
    const url = new URL(`${this.baseUrl}/v1/tail`);
    url.searchParams.set('projectId', projectId);
    if (q) url.searchParams.set('q', q);
    return await this.fetchImpl(url.toString(), {
      headers: { [INGEST_SECRET_HEADER]: this.secret },
      ...(signal ? { signal } : {}),
    });
  }

  async syncSchema(projectId: string, events: readonly ITelemetryEventSchema[], schemaHash: string): Promise<void> {
    try {
      await this.fetchImpl(`${this.baseUrl}/v1/schema`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          [INGEST_SECRET_HEADER]: this.secret,
        },
        body: JSON.stringify({ projectId, schemaHash, events }),
      });
    } catch {
      // safe: best-effort sync; ingest falls back to standard sanitization if unreachable
    }
  }

  async putSymbolicated(records: readonly ISymbolicatedStackRecord[]): Promise<void> {
    if (records.length === 0) return;
    try {
      await this.fetchImpl(`${this.baseUrl}/v1/symbolicated`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          [INGEST_SECRET_HEADER]: this.secret,
        },
        body: JSON.stringify({ records }),
      });
    } catch {
      // safe: best-effort write-through cache; failed insert never breaks query response
    }
  }
}
