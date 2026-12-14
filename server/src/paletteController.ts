import { AppError } from '@mosetta/core';
import { ErrorGate } from '@mosetta/core/internal';
import type { TelemetryQueryError } from './errors';
import type { TelemetryIngestAuth } from './ingestAuth';
import type { TelemetryIngestBuffer } from './ingestBuffer';
import type { TelemetrySymbolicationWorker } from './ingestSymbolicator';
import { TelemetryIngestParser } from './ingestValidation';
import { TELEMETRY_MQL_GUIDE, TELEMETRY_QUERY_FIELDS, TELEMETRY_QUERY_RETENTION, TelemetryQueryEngine } from './query';
import type { ITelemetryMqlBatchResult } from './query';
import { TelemetrySchemaCatalog } from './schema';
import type { ITelemetryStore } from './types';

const MAX_QUERY_BYTES = 96 * 1024;

async function resolveStacks(
  result: ITelemetryMqlBatchResult, projectId: string, worker: TelemetrySymbolicationWorker, signal: AbortSignal,
): Promise<ITelemetryMqlBatchResult> {
  const events = result.results.flatMap(item =>
    'dataset' in item && item.dataset.kind === 'events' ? item.dataset.rows : []);
  if (!events.length) return result;
  const resolved = await worker.resolveEvents(projectId, events, AbortSignal.any([signal, AbortSignal.timeout(2_000)]));
  let offset = 0;
  return {
    results: result.results.map(item => {
      if (!('dataset' in item) || item.dataset.kind !== 'events') return item;
      const rows = resolved.slice(offset, offset + item.dataset.rows.length);
      offset += rows.length;
      return { ...item, dataset: { ...item.dataset, rows } };
    }),
  };
}

/** The host authenticates the binding and sets the project header. Caller data cannot select a project. */
export class TelemetryPaletteController {
  static async handle(
    request: Request,
    url: URL,
    auth: TelemetryIngestAuth,
    buffer: TelemetryIngestBuffer,
    store: ITelemetryStore,
    worker: TelemetrySymbolicationWorker | null,
  ): Promise<Response> {
    const json = TelemetryIngestParser.jsonResponse;
    if (!auth.isServerAuthorized(request)) return json(401, { error: { code: 'UNAUTHORIZED', message: 'Invalid collector credentials' } });
    const projectId = request.headers.get('x-mosetta-project-id')?.trim();
    if (!projectId) return json(403, { error: { code: 'MISSING_PROJECT_ID', message: 'A project binding is required' } });
    if (url.searchParams.has('projectId')) return json(400, { error: { code: 'UNEXPECTED_PROJECT_ID', message: 'The project is supplied by the host' } });
    try {
      if (request.method === 'GET' && url.pathname === '/v1/palette/schema') {
        const events = buffer.eventsOf(projectId);
        const catalog = TelemetrySchemaCatalog.build(projectId, events.length ? [{ telemetryEvents: events }] : []);
        return json(200, {
          ...catalog, fields: TELEMETRY_QUERY_FIELDS, mql: TELEMETRY_MQL_GUIDE,
          retention: { ...TELEMETRY_QUERY_RETENTION, ...store.mqlRetention },
        });
      }
      if (request.method === 'GET' && url.pathname === '/v1/palette/pipeline') {
        await buffer.flush();
        return json(200, await store.pipeline({ ...TelemetryIngestParser.pipelineQueryFromUrl(url), projectId }));
      }
      if (request.method !== 'POST' || url.pathname !== '/v1/palette/query') return json(404, { error: { code: 'NOT_FOUND', message: 'Unknown palette operation' } });
      const body = await TelemetryIngestParser.readJsonBody<Record<string, unknown> | null>(request, MAX_QUERY_BYTES);
      if (body && Object.hasOwn(body, 'projectId')) return json(400, { error: { code: 'UNEXPECTED_PROJECT_ID', message: 'The project is supplied by the host' } });
      const { single, queries } = TelemetryQueryEngine.parseBatch(body);
      await buffer.flush();
      const raw = await TelemetryQueryEngine.runBatch(store, { projectId, queries, signal: request.signal });
      const result = worker ? await resolveStacks(raw, projectId, worker, request.signal) : raw;
      if (!single) return json(200, result);
      const [entry] = result.results;
      if ('dataset' in entry) return json(200, entry.dataset);
      const { error } = entry;
      const status = error.code === 'INVALID_QUERY' ? 400 : error.code === 'QUERY_LIMIT_EXCEEDED' ? 422 : 502;
      return json(status, { error });
    } catch (caught) {
      const { payload } = ErrorGate.normalize(caught, 'Telemetry request failed');
      const { code, status, message } = payload;
      const location = AppError.isAppError<TelemetryQueryError>(caught, 'INVALID_QUERY') ? { offset: caught.offset } : {};
      return json(status, { error: { code, message, ...location } });
    }
  }
}
