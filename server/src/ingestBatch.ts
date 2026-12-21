import { Errors } from '@mosetta/core';
import { TelemetryIngestParser } from './ingestValidation';
import { TelemetrySanitizer } from './sanitize';
import type { ITelemetryBatchRequest, ITelemetryEvent } from './types';

const MAX_SERVER_BODY_BYTES = 512 * 1024;
const MAX_SERVER_EVENTS_PER_BATCH = 2000;

/** Pure parsing and redaction. No grants, credentials, project state or writes. */
export async function normalizeServerBatch(request: Request): Promise<ITelemetryEvent[] | Response> {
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
    normalized.push(ev);
  }
  return normalized;
}
