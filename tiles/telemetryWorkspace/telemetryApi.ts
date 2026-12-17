import { CallerFetchError, type ISiteOfCall } from '@mosetta/server-action/core';
import {
  experimentResultsQueries, foldExperimentResults, quoteTelemetryValue, telemetryHealthQueries, telemetryHealthSamples,
} from '../../server/src/query';
import type {
  IExperimentResults, IExperimentResultsQuery, ITelemetryMqlBatchItem, ITelemetryMqlBatchResult, TTelemetryDataset,
} from '../../server/src/query';
import type { IActiveTelemetryAlert } from '../../server/src/management';
import { TelemetryRequestError } from '../../src/errors';
import { TelemetryManagement } from '../../src/store/telemetryManagement';
import type { IDatabase } from '@mosetta/server-action/server';
import type { IHealthInput, IViewsInput } from './telemetryCommon';

const BASE = '/__mosetta__/bindings/collector/';

function resultDataset(batch: ITelemetryMqlBatchResult, id: string): TTelemetryDataset {
  const result = batch.results.find((item) => item.id === id);
  if (!result) throw new TelemetryRequestError(`The query returned no result for ${id}`);
  if ('error' in result) throw new TelemetryRequestError(result.error.message, 422, result.error.code);
  return result.dataset;
}

/** All requests use this invocation's delegated project. No caller-supplied site, URL, or credentials. */
export class TelemetryApi {
  readonly management: TelemetryManagement;

  constructor(private readonly site: ISiteOfCall, database: IDatabase, projectId: string) {
    this.management = new TelemetryManagement(database, projectId);
  }

  async request<T>(path: string, value?: unknown): Promise<T> {
    const response = await this.site.fetch(BASE + path, {
      method: value === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: value === undefined ? undefined : JSON.stringify(value),
    });
    if (response.status === 204) return null as T;
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
      throw new CallerFetchError(response.status, body?.error?.code ?? 'TELEMETRY_UNAVAILABLE', body?.error?.message ?? 'Telemetry is unavailable');
    }
    return await response.json() as T;
  }

  async view({ view, from, q }: IViewsInput): Promise<unknown> {
    if (view === 'alerts') return { alerts: await this.management.listAlerts() };
    if (view === 'alerts/active') return this.alertSnapshot();
    const search = new URLSearchParams();
    if (from) search.set('from', from);
    if (q) search.set('q', q);
    return this.request('pipeline' + (search.size ? '?' + search.toString() : ''));
  }

  async alertSnapshot(): Promise<{ alerts: readonly IActiveTelemetryAlert[]; unavailable?: boolean }> {
    try {
      return { alerts: await this.active() };
    } catch (error) {
      if (error instanceof CallerFetchError && error.code === 'COLLECTOR_NOT_CONFIGURED') {
        return { alerts: [], unavailable: true };
      }
      throw error;
    }
  }

  private active(): Promise<readonly IActiveTelemetryAlert[]> {
    return this.management.active((queries) => this.batch(queries));
  }

  private batch(queries: readonly ITelemetryMqlBatchItem[]): Promise<ITelemetryMqlBatchResult> {
    return this.request('query', { queries });
  }

  async health({ window = '24h' }: IHealthInput): Promise<unknown> {
    const routeQueries = telemetryHealthQueries({ window, group: 'route' });
    const tileGroups = telemetryHealthQueries({ window, group: 'tile' }).find(({ id }) => id === 'groups')!;
    const [health, active] = await Promise.all([
      this.batch([...routeQueries, { ...tileGroups, id: 'tiles' }]),
      this.active(),
    ]);
    const topErrors = resultDataset(health, 'errors');
    const sampleQueries = topErrors.kind === 'table' ? telemetryHealthSamples(topErrors.rows, topErrors.meta) : [];
    const samples = sampleQueries.length ? (await this.batch(sampleQueries)).results : [];
    const errorSamples = Object.fromEntries(samples.map((sample) => [sample.id, 'error' in sample
      ? { error: sample.error }
      : sample.dataset.kind === 'events' ? sample.dataset.rows[0] ?? null : null]));
    return {
      window, summary: resultDataset(health, 'summary'), pages: resultDataset(health, 'groups'),
      tiles: resultDataset(health, 'tiles'), topErrors, errorSamples, alerts: active,
    };
  }

  /** Batches of queries run in parallel; one table comes back whatever their number. */
  experimentResults(query: IExperimentResultsQuery): Promise<IExperimentResults> {
    return Promise.all(experimentResultsQueries(query).map((queries) => this.batch(queries)))
      .then((batches) => foldExperimentResults(query, batches));
  }

  async trace(traceId: string): Promise<unknown> {
    const q = `last=14d traceId=${quoteTelemetryValue(traceId)} | limit 200`;
    const dataset = await this.request<TTelemetryDataset>('query', { q });
    if (dataset.kind !== 'events') throw new TelemetryRequestError('The trace query did not return events');
    return { ...dataset, traceId, rows: [...dataset.rows].sort((a, b) => a.ts.localeCompare(b.ts)) };
  }
}
