import { Errors } from '@mosetta/core';
import { TelemetryPaletteController } from './paletteController';
import { TelemetryIngestAuth } from './ingestAuth';
import type { ITelemetryIngestStats } from './ingestBuffer';
import { TelemetryIngestBuffer } from './ingestBuffer';
import { TelemetryIngestMqlQuery } from './ingestMqlQuery';
import { filterSymbolicatedRecords, TelemetrySymbolicationWorker } from './ingestSymbolicator';
import { TelemetryTailStream } from './ingestTail';
import { TelemetryIngestParser } from './ingestValidation';
import { TelemetrySanitizer } from './sanitize';
import type { ITelemetryEventSchema } from '@mosetta/telemetry-core';
import { TelemetrySchemaValidator } from '@mosetta/telemetry-core';
import type {
  ITelemetryBatchRequest,
  ITelemetryEvent,
  ITelemetryStore,
  TTelemetryListener,
} from './types';

export type { ITelemetryIngestStats } from './ingestBuffer';

const MAX_SERVER_BODY_BYTES = 512 * 1024;
const MAX_SCHEMA_BODY_BYTES = 256 * 1024;
const MAX_SERVER_EVENTS_PER_BATCH = 2000;

export interface ITelemetryIngestOptions {
  readonly store: ITelemetryStore;
  /** Server-side credential for ingestion and collector operations. */
  readonly secret: string;
  /** Flush interval in milliseconds (default 1500). Set 0 to disable background timer. */
  readonly flushIntervalMs?: number;
  /** Flush immediately when buffer reaches this size (default 500). */
  readonly flushBatchSize?: number;
  /** Hard RAM cap; incoming events are dropped once full (default 20000). */
  readonly maxBufferSize?: number;
  /** Read-only host source map endpoint. */
  readonly symbolicateEndpointUrl?: string;
  /** Service token for private source map access. */
  readonly symbolicateSecret?: string;
  readonly symbolicateIntervalMs?: number;
  readonly symbolicateBatchThreshold?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Accepts server envelopes over a private authenticated connection, buffers in RAM with drop-on-overload,
 * flushes batches to ClickHouse (or MemoryTelemetryStore), and serves /v1/query, /v1/pipeline, /v1/tail.
 */
export class TelemetryIngestController {
  private readonly store: ITelemetryStore;

  private readonly auth: TelemetryIngestAuth;

  private readonly buffer: TelemetryIngestBuffer;

  private readonly symbolicator: TelemetrySymbolicationWorker | null;

  constructor(options: ITelemetryIngestOptions) {
    this.store = options.store;
    this.auth = new TelemetryIngestAuth(options.secret);
    this.buffer = new TelemetryIngestBuffer({
      store: options.store,
      flushIntervalMs: options.flushIntervalMs ?? 1500,
      flushBatchSize: Math.max(1, options.flushBatchSize ?? 500),
      maxBufferSize: Math.max(1, options.maxBufferSize ?? 20_000),
      onPersisted: events => this.symbolicator?.observeEvents(events),
    });
    const hasSymbolicator = Boolean(options.symbolicateEndpointUrl?.trim() && options.symbolicateSecret?.trim());
    this.symbolicator = hasSymbolicator
      ? new TelemetrySymbolicationWorker({
        store: options.store, endpointUrl: options.symbolicateEndpointUrl!, secret: options.symbolicateSecret!,
        intervalMs: options.symbolicateIntervalMs, batchThreshold: options.symbolicateBatchThreshold, fetchImpl: options.fetchImpl,
      })
      : null;
  }

  get stats(): ITelemetryIngestStats {
    return this.buffer.stats;
  }

  /** Register or update a project's declared palette event schemas in RAM for soft-strict validation. */
  setProjectSchema(projectId: string, events: readonly ITelemetryEventSchema[], hash = ''): void {
    this.buffer.setProjectSchema(projectId, events, hash);
  }

  /** Flush buffered events to the underlying store in batches; drops on persistent overload. */
  async flush(): Promise<number> {
    return await this.buffer.flush();
  }

  subscribe(projectId: string, listener: TTelemetryListener): () => void {
    return this.buffer.subscribe(projectId, listener);
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    if (pathname.startsWith('/v1/palette/')) {
      return TelemetryPaletteController.handle(request, url, this.auth, this.buffer, this.store, this.symbolicator);
    }
    switch (request.method) {
      case 'GET':
        return await this.handleGetRoute(request, url);
      case 'POST':
        return await this.handlePostRoute(request, pathname);
      case 'PUT':
        return pathname === '/v1/schema'
          ? await this.handleSchemaSync(request)
          : TelemetryIngestParser.jsonResponse(404, { error: 'NOT_FOUND' });
      default:
        return TelemetryIngestParser.jsonResponse(404, { error: 'NOT_FOUND' });
    }
  }

  private async handlePostRoute(request: Request, pathname: string): Promise<Response> {
    if (pathname === '/v1/server') return await this.handleServerIngest(request);
    if (pathname === '/v1/query') return await this.handleAuthorizedRead(request, () => TelemetryIngestMqlQuery.execute(request, this.store));
    if (pathname === '/v1/schema') return await this.handleSchemaSync(request);
    if (pathname === '/v1/symbolicated') return await this.handleSymbolicatedWrite(request);
    return TelemetryIngestParser.jsonResponse(404, { error: 'NOT_FOUND' });
  }

  private async handleGetRoute(request: Request, url: URL): Promise<Response> {
    if (url.pathname === '/v1/health' || url.pathname === '/health') {
      return TelemetryIngestParser.jsonResponse(200, { ok: true, ...this.stats });
    }
    switch (url.pathname) {
      case '/v1/query':
        return await this.handleAuthorizedRead(request, () => this.store.query(TelemetryIngestParser.queryFromUrl(url)));
      case '/v1/pipeline':
        return await this.handleAuthorizedRead(request, () => this.store.pipeline(TelemetryIngestParser.pipelineQueryFromUrl(url)));
      case '/v1/aggregate':
        return await this.handleAuthorizedRead(request, () => this.store.aggregate(TelemetryIngestParser.aggregateQueryFromUrl(url)));
      case '/v1/tail':
        if (!this.auth.isServerAuthorized(request)) {
          return TelemetryIngestParser.jsonResponse(401, { error: 'UNAUTHORIZED' });
        }
        return TelemetryTailStream.createResponse({
          url,
          signal: request.signal,
          subscribe: (projectId, listener) => this.subscribe(projectId, listener),
        });
      default:
        return TelemetryIngestParser.jsonResponse(404, { error: 'NOT_FOUND' });
    }
  }

  private async handleAuthorizedRead<T>(request: Request, operation: () => Promise<T>): Promise<Response> {
    if (!this.auth.isServerAuthorized(request)) {
      return TelemetryIngestParser.jsonResponse(401, { error: 'UNAUTHORIZED' });
    }
    try {
      await this.flush();
      return TelemetryIngestParser.jsonResponse(200, await operation());
    } catch (err) {
      return TelemetryIngestParser.errorResponse(Errors.toError(err));
    }
  }

  private async handleSchemaSync(request: Request): Promise<Response> {
    if (!this.auth.isServerAuthorized(request)) {
      return TelemetryIngestParser.jsonResponse(401, { error: 'UNAUTHORIZED' });
    }
    let body: { readonly projectId?: unknown; readonly schemaHash?: unknown; readonly events?: unknown };
    try {
      body = await TelemetryIngestParser.readJsonBody(request, MAX_SCHEMA_BODY_BYTES);
    } catch (err) {
      return TelemetryIngestParser.errorResponse(Errors.toError(err));
    }
    const projectId = typeof body?.projectId === 'string' ? body.projectId.trim() : '';
    if (!projectId) return TelemetryIngestParser.jsonResponse(400, { error: 'MISSING_PROJECT_ID' });
    const events = TelemetrySchemaValidator.serializeEvents(body.events);
    this.setProjectSchema(projectId, events, typeof body.schemaHash === 'string' ? body.schemaHash : '');
    return TelemetryIngestParser.jsonResponse(200, { ok: true, projectId, events: events.length });
  }

  private async handleServerIngest(request: Request): Promise<Response> {
    if (!this.auth.isServerAuthorized(request)) {
      return TelemetryIngestParser.jsonResponse(401, { error: 'UNAUTHORIZED' });
    }
    let parsed: { readonly events?: unknown };
    try {
      parsed = await TelemetryIngestParser.readJsonBody(request, MAX_SERVER_BODY_BYTES);
    } catch (err) {
      return TelemetryIngestParser.errorResponse(Errors.toError(err));
    }
    if (!Array.isArray(parsed?.events) || !parsed.events.length || parsed.events.length > MAX_SERVER_EVENTS_PER_BATCH) {
      return TelemetryIngestParser.jsonResponse(400, { error: 'INVALID_BATCH' });
    }
    const now = Date.now();
    const normalized: ITelemetryEvent[] = [];
    for (const item of parsed.events) {
      if (!item || typeof item !== 'object') return TelemetryIngestParser.jsonResponse(400, { error: 'INVALID_EVENT' });
      const ev = TelemetrySanitizer.normalizeEvent(item as ITelemetryBatchRequest['events'][number], {}, now);
      if (!ev?.projectId) return TelemetryIngestParser.jsonResponse(400, { error: 'INVALID_EVENT' });
      normalized.push(this.buffer.applyProjectSchema(ev));
    }
    return TelemetryIngestParser.jsonResponse(202, this.buffer.enqueue(normalized));
  }

  private async handleSymbolicatedWrite(request: Request): Promise<Response> {
    if (!this.auth.isServerAuthorized(request)) return TelemetryIngestParser.jsonResponse(401, { error: 'UNAUTHORIZED' });
    if (!this.store.writeSymbolicatedStacks) return TelemetryIngestParser.jsonResponse(501, { error: 'SYMBOLICATION_UNSUPPORTED' });
    try {
      const body = await TelemetryIngestParser.readJsonBody<{ readonly records?: unknown }>(request, MAX_SCHEMA_BODY_BYTES);
      const records = filterSymbolicatedRecords(body?.records);
      if (records.length > 0) await this.store.writeSymbolicatedStacks(records);
      return TelemetryIngestParser.jsonResponse(200, { ok: true, written: records.length });
    } catch (err) {
      return TelemetryIngestParser.errorResponse(Errors.toError(err));
    }
  }

  async close(): Promise<void> {
    this.symbolicator?.close();
    await this.buffer.close();
  }
}
