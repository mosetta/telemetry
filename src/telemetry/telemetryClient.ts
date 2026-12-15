import type { IAggregateResult, IPipelineResult, ITelemetryQueryResult } from '../../server/src/types';
import type { ITelemetryMqlBatchItem, TTelemetryDataset } from '../../server/src/query';
import type {
  IActiveTelemetryAlert, ITelemetryAlertDefinition, ITelemetryAlertRule, ITelemetryDashboard, ITelemetryDashboardDefinition,
} from '../../server/src/management';
import type { IProjectTelemetryCatalog } from '../../server/src/schema';
import type { IChangeInput, IQueryInput, IViewsInput, TQueryResult } from '../../tiles/telemetryWorkspace/telemetryCommon';
import { TelemetryRequestError } from '../errors';
import { telemetryStateStore } from './telemetryState';

interface ITelemetryQueryRequest {
  readonly query: string;
  readonly signal?: AbortSignal;
}

export type TMqlResult
  = | { readonly id: string; readonly dataset: TTelemetryDataset; readonly error?: never }
  | { readonly id: string; readonly dataset?: never; readonly error: { readonly code: string; readonly message: string; readonly offset?: number } };

interface ITelemetryActions {
  schema(input: {}): Promise<IProjectTelemetryCatalog>;
  query(input: IQueryInput): Promise<TQueryResult>;
  dashboards(input: {}): Promise<{ dashboards: readonly ITelemetryDashboard[] }>;
  read(input: IViewsInput): Promise<unknown>;
  change(input: IChangeInput): Promise<unknown>;
}

/** All tiles call the installed palette's versioned actions. Aborted views discard late results. */
export class TelemetryClient {
  constructor(private readonly actions: ITelemetryActions) {}

  async fetchSchema(signal?: AbortSignal): Promise<IProjectTelemetryCatalog> {
    const catalog = await this.actions.schema({});
    signal?.throwIfAborted();
    return catalog;
  }

  async fetchBatch(queries: readonly ITelemetryMqlBatchItem[], signal?: AbortSignal): Promise<readonly TMqlResult[]> {
    const batch = await this.actions.query({ queries });
    signal?.throwIfAborted();
    if (!('results' in batch)) throw new TelemetryRequestError('Expected an MQL batch');
    return batch.results;
  }

  async activeAlerts(signal?: AbortSignal): Promise<readonly IActiveTelemetryAlert[]> {
    const result = await this.actions.read({ view: 'alerts/active' }) as { alerts: IActiveTelemetryAlert[]; unavailable?: boolean };
    signal?.throwIfAborted();
    if (result.unavailable) throw new TelemetryRequestError('The host has no collector connection.');
    return result.alerts;
  }

  async alertRules(signal?: AbortSignal): Promise<readonly ITelemetryAlertRule[]> {
    const result = await this.actions.read({ view: 'alerts' }) as { alerts: ITelemetryAlertRule[] };
    signal?.throwIfAborted();
    return result.alerts;
  }

  saveAlert(value: Partial<ITelemetryAlertDefinition>, id?: string): Promise<ITelemetryAlertRule> {
    return this.actions.change({ resource: 'alerts', method: id ? 'PATCH' : 'POST', id, value }) as Promise<ITelemetryAlertRule>;
  }

  async deleteAlert(id: string): Promise<void> {
    await this.actions.change({ resource: 'alerts', method: 'DELETE', id });
  }

  async dashboards(signal?: AbortSignal): Promise<readonly ITelemetryDashboard[]> {
    const result = await this.actions.dashboards({});
    signal?.throwIfAborted();
    return result.dashboards;
  }

  saveDashboard(definition: ITelemetryDashboardDefinition, id?: string, updatedAtMs?: number): Promise<ITelemetryDashboard> {
    return this.actions.change({
      resource: 'dashboards', method: id ? 'PATCH' : 'POST', id, value: { ...definition, updatedAtMs },
    }) as Promise<ITelemetryDashboard>;
  }

  async deleteDashboard(id: string): Promise<void> {
    await this.actions.change({ resource: 'dashboards', method: 'DELETE', id });
  }

  async fetchPipeline({ query: q, signal }: ITelemetryQueryRequest): Promise<IPipelineResult> {
    const data = await this.actions.read({ view: 'pipeline', q, from: telemetryStateStore.defaultFromFor(q) });
    signal?.throwIfAborted();
    return data as IPipelineResult;
  }

  async fetchEvents({ query: q, limit, signal }: ITelemetryQueryRequest & { limit: number }): Promise<ITelemetryQueryResult> {
    const data = await this.actions.query({ q, from: telemetryStateStore.defaultFromFor(q) });
    signal?.throwIfAborted();
    if (!('kind' in data) || data.kind !== 'events') throw new TelemetryRequestError('Expected an event query');
    return { events: data.rows.slice(0, limit), total: data.totalEvents, hasMore: data.hasMore || data.rows.length > limit };
  }

  async fetchAggregate({ query: q, signal }: ITelemetryQueryRequest): Promise<IAggregateResult> {
    const data = await this.actions.query({ q, from: telemetryStateStore.defaultFromFor(q) });
    signal?.throwIfAborted();
    if (!('kind' in data) || data.kind === 'events' || data.kind === 'funnel') throw new TelemetryRequestError('Expected a metric query');
    const rows = data.rows.map((row) => Object.fromEntries(Object.entries(row)
      .filter((entry): entry is [string, string | number] => typeof entry[1] === 'string' || typeof entry[1] === 'number')));
    return { ...data, rows, kind: data.kind === 'kpi' ? 'scalar' : data.kind };
  }
}
