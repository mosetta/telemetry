import { normalizeServerBatch } from './ingestBatch';
import { TelemetryIngestParser } from './ingestValidation';
import { TelemetryNodeIngestServer } from './ingestNode';
import type { INodeIngestServer } from './ingestNode';
import type { ITelemetryEvent } from './types';

export type TBatchWorker = (request: Request) => Promise<Response>;

function envelope(body: ArrayBuffer | string, signal?: AbortSignal): Request {
  return new Request('https://telemetry.invalid/batch', { method: 'POST', body, signal });
}

/** Isolate rotation cannot discard pending writes, schemas, subscriptions or symbolication tasks. */
export async function startCollector(
  env: Record<string, string | undefined>,
  processBatch: TBatchWorker,
  port = 9100,
): Promise<INodeIngestServer> {
  const probe = await processBatch(envelope(JSON.stringify({
    events: [{ projectId: 'probe', traceId: 'probe', name: 'collector.ready' }],
  })));
  const result = await probe.json();
  if (probe.status !== 200 || !Array.isArray(result) || result.length !== 1 || result[0]?.name !== 'collector.ready') {
    throw new Error('Telemetry batch worker is unavailable');
  }

  return TelemetryNodeIngestServer.startFromEnv(env, {
    host: '127.0.0.1',
    port,
    // The host already groups events into batches. Wait for ClickHouse before acknowledging a flush.
    asyncInsert: false,
    deferMigration: true,
    async normalizeBatch(request) {
      const body = await request.arrayBuffer();
      const reply = await processBatch(envelope(body, request.signal));
      // Capacity may temporarily be reserved by user requests. This operation is pure and
      // bounded by the Node body limit; no event was queued and no storage call is replayed.
      if (reply.status === 503) {
        await reply.body?.cancel();
        return normalizeServerBatch(envelope(body, request.signal));
      }
      if (reply.status === 400 || reply.status === 413) return reply;
      if (reply.status !== 200) {
        await reply.body?.cancel();
        return TelemetryIngestParser.jsonResponse(503, { error: 'BATCH_UNAVAILABLE' });
      }
      return await reply.json() as ITelemetryEvent[];
    },
  });
}
