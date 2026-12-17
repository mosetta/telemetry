import type { IBadgeInput } from './entityBadges';
import { ServerActionToken } from '@mosetta/server-action/core';
import type {
  IExperimentResults, IExperimentResultsQuery, ITelemetryMqlBatchItem, ITelemetryMqlBatchResult, TTelemetryDataset,
} from '../../server/src/query';
import type { ITelemetryDashboard, ITelemetryDashboardDefinition } from '../../server/src/management';
import type { IProjectTelemetryCatalog } from '../../server/src/schema';

export interface IQueryInput {
  readonly q?: string;
  readonly from?: string;
  readonly to?: string;
  readonly queries?: readonly ITelemetryMqlBatchItem[];
}

export type TSaveDashboard = Omit<ITelemetryDashboardDefinition, 'description'> & { readonly description?: string };
export type TQueryResult = ITelemetryMqlBatchResult | TTelemetryDataset;
export interface IHealthInput { readonly window?: '1h' | '24h' | '7d' }
export interface ITraceInput { readonly traceId: string }
export interface IViewsInput {
  readonly view: 'alerts' | 'alerts/active' | 'pipeline';
  readonly q?: string;
  readonly from?: string;
}
export interface IChangeInput {
  readonly resource: 'alerts' | 'dashboards';
  readonly id?: string;
  readonly value?: Record<string, unknown>;
  readonly method: 'POST' | 'PATCH' | 'DELETE';
}

const serverModuleName = 'telemetryWorkspace';
export const schemaToken = new ServerActionToken<{}, IProjectTelemetryCatalog>({ serverModuleName, actionName: 'readSchema' });
export const queryToken = new ServerActionToken<IQueryInput, TQueryResult>({ serverModuleName, actionName: 'query' });
export const healthToken = new ServerActionToken<IHealthInput, unknown>({ serverModuleName, actionName: 'health' });
export const traceToken = new ServerActionToken<ITraceInput, unknown>({ serverModuleName, actionName: 'trace' });
export const listToken = new ServerActionToken<{}, { dashboards: readonly ITelemetryDashboard[] }>({ serverModuleName, actionName: 'listDashboards' });
export const saveToken = new ServerActionToken<TSaveDashboard, ITelemetryDashboard>({ serverModuleName, actionName: 'saveDashboard' });
export const viewsToken = new ServerActionToken<IViewsInput, unknown>({ serverModuleName, actionName: 'readView' });
export const changeToken = new ServerActionToken<IChangeInput, unknown>({ serverModuleName, actionName: 'changeView' });
export const badgesToken = new ServerActionToken<IBadgeInput, unknown>({ serverModuleName, actionName: 'entityBadges' });
export const resultsToken = new ServerActionToken<IExperimentResultsQuery, IExperimentResults>({ serverModuleName, actionName: 'experimentResults' });
