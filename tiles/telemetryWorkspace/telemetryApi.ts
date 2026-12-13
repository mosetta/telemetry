import { CallerFetchError, type ISiteOfCall } from '@mosetta/server-action/core';
import { telemetryHealthQueries, telemetryHealthSamples, quoteTelemetryValue } from '@mosetta/telemetry/query';
import type { ITelemetryMqlBatchItem, ITelemetryMqlBatchResult, TTelemetryDataset } from '@mosetta/telemetry/query';
import type { IActiveTelemetryAlert } from '@mosetta/telemetry/management';
import { TelemetryRequestError } from '../../src/errors';
import type { IChangeInput, IHealthInput, IViewsInput } from './telemetryCommon';

const BASE = '/__mosetta__/telemetry/';

function resultDataset(batch: ITelemetryMqlBatchResult, id: string): TTelemetryDataset {
  const result = batch.results.find((item) => item.id === id);
  if (!result) throw new TelemetryRequestError(`The query returned no result for ${id}`);
  if ('error' in result) throw new TelemetryRequestError(result.error.message, 422, result.error.code);
  return result.dataset;
}

/** All requests use this invocation's delegated project. No caller-supplied site, URL, or credentials. */
export class TelemetryApi {
  constructor(private readonly site: ISiteOfCall) {}

  async request<T>(path: string, value?: unknown, method = value === undefined ? 'GET' : 'POST', createOnly = false): Promise<T> {
    const response = await this.site.fetch(BASE + path, {
      method,
      headers: { 'content-type': 'application/json', ...(createOnly ? { 'if-none-match': '*' } : {}) },
      body: value === undefined ? undefined : JSON.stringify(value),
    });
    if (response.status === 204) return null as T;
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
      throw new CallerFetchError(response.status, body?.error?.code ?? 'TELEMETRY_UNAVAILABLE', body?.error?.message ?? 'Telemetry is unavailable');
    }
    return await response.json() as T;
  }

  view({ view, from, q }: IViewsInput): Promise<unknown> {
    const search = new URLSearchParams();
    if (from) search.set('from', from);
    if (q) search.set('q', q);
    return this.request(view + (view === 'pipeline' && search.size ? '?' + search.toString() : ''));
  }

  change({ resource, id, method, value }: IChangeInput): Promise<unknown> {
    return this.request(resource + (id ? '/' + id : ''), value, method, method === 'POST' && resource === 'dashboards');
  }

  private batch(queries: readonly ITelemetryMqlBatchItem[]): Promise<ITelemetryMqlBatchResult> {
    return this.request('query', { queries });
  }

  async health({ window = '24h' }: IHealthInput): Promise<unknown> {
    const routeQueries = telemetryHealthQueries({ window, group: 'route' });
    const tileGroups = telemetryHealthQueries({ window, group: 'tile' }).find(({ id }) => id === 'groups')!;
    const [health, active] = await Promise.all([
      this.batch([...routeQueries, { ...tileGroups, id: 'tiles' }]),
      this.request<{ alerts: readonly IActiveTelemetryAlert[] }>('alerts/active'),
    ]);
    const topErrors = resultDataset(health, 'errors');
    const sampleQueries = topErrors.kind === 'table' ? telemetryHealthSamples(topErrors.rows, topErrors.meta) : [];
    const samples = sampleQueries.length ? (await this.batch(sampleQueries)).results : [];
    const errorSamples = Object.fromEntries(samples.map((sample) => [sample.id, 'error' in sample
      ? { error: sample.error }
      : sample.dataset.kind === 'events' ? sample.dataset.rows[0] ?? null : null]));
    return {
      window, summary: resultDataset(health, 'summary'), pages: resultDataset(health, 'groups'),
      tiles: resultDataset(health, 'tiles'), topErrors, errorSamples, alerts: active.alerts,
    };
  }

  async trace(traceId: string): Promise<unknown> {
    const q = `last=14d traceId=${quoteTelemetryValue(traceId)} | limit 200`;
    const dataset = await this.request<TTelemetryDataset>('query', { q });
    if (dataset.kind !== 'events') throw new TelemetryRequestError('The trace query did not return events');
    return { ...dataset, traceId, rows: [...dataset.rows].sort((a, b) => a.ts.localeCompare(b.ts)) };
  }
}
