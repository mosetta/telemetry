import { TelemetryQueryError, TelemetryQueryParser } from '../../server/src/query';
import type { IParsedTelemetryQuery } from '../../server/src/query';

export function telemetryRecord(input: unknown): Readonly<Record<string, unknown>> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TelemetryQueryError('Expected a JSON object', 0);
  }
  return input as Readonly<Record<string, unknown>>;
}

export function telemetryText(value: unknown, name: string, bounds: { readonly max: number; readonly allowEmpty?: boolean }): string {
  if (typeof value !== 'string' || value.length > bounds.max || (!bounds.allowEmpty && !value.trim())) {
    throw new TelemetryQueryError(`Invalid ${name} (maximum ${bounds.max} characters)`, 0);
  }
  return value.trim();
}

export function parseSavedMql(text: string): IParsedTelemetryQuery {
  const result = TelemetryQueryParser.parse(text);
  if (!result.ok) throw new TelemetryQueryError(result.error, result.offset);
  return result.query;
}
