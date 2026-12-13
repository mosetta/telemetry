import { createContext, useContext, useMemo } from 'react';
import { useServerActionCall } from '@mosetta/react/server-action';
import type { IPipelineResult } from '@mosetta/telemetry';
import type { IActiveTelemetryAlert, ITelemetryAlertRule, ITelemetryDashboard } from '@mosetta/telemetry/management';
import { TelemetryClient } from '../../src/telemetry/telemetryClient';
import { telemetryStateStore } from '../../src/telemetry/telemetryState';
import { TelemetryRequestError } from '../../src/errors';
import { changeToken, listToken, queryToken, schemaToken, viewsToken } from './telemetryCommon';

export type TTelemetryPort = Pick<TelemetryClient,
  'fetchSchema' | 'fetchBatch' | 'fetchPipeline' | 'activeAlerts' | 'alertRules' | 'saveAlert' | 'deleteAlert'
  | 'dashboards' | 'saveDashboard' | 'deleteDashboard'>;

export const TelemetryContext = createContext<TTelemetryPort | null>(null);

/** Standalone tiles in the local development adapter use its original HTTP telemetry reader. */
export function useTelemetryPort(endpoint?: string | null): TTelemetryPort {
  const port = useContext(TelemetryContext);
  return useMemo(() => port ?? new TelemetryClient(endpoint ?? ''), [endpoint, port]);
}

/** One action per batch. A stale UI result is discarded by the owning effect on navigation. */
export function useProjectTelemetry(): TTelemetryPort {
  const schema = useServerActionCall(schemaToken);
  const query = useServerActionCall(queryToken);
  const dashboards = useServerActionCall(listToken);
  const read = useServerActionCall(viewsToken);
  const change = useServerActionCall(changeToken);
  return useMemo<TTelemetryPort>(() => ({
    fetchSchema: () => schema({}),
    fetchBatch: async (queries) => {
      const result = await query({ queries });
      if (!('results' in result)) throw new TelemetryRequestError('Expected an MQL batch');
      return result.results;
    },
    fetchPipeline: ({ query: q }) => read({
      view: 'pipeline', q, from: telemetryStateStore.defaultFromFor(q),
    }) as Promise<IPipelineResult>,
    activeAlerts: async () => (await read({ view: 'alerts/active' }) as { alerts: IActiveTelemetryAlert[] }).alerts,
    alertRules: async () => (await read({ view: 'alerts' }) as { alerts: ITelemetryAlertRule[] }).alerts,
    saveAlert: (value, id) => change({
      resource: 'alerts', method: id ? 'PATCH' : 'POST', id, value,
    }) as Promise<ITelemetryAlertRule>,
    deleteAlert: async (id) => { await change({ resource: 'alerts', method: 'DELETE', id }); },
    dashboards: async () => (await dashboards({})).dashboards,
    saveDashboard: (definition, id, updatedAtMs) => change({
      resource: 'dashboards', method: id ? 'PATCH' : 'POST', id, value: { ...definition, updatedAtMs },
    }) as Promise<ITelemetryDashboard>,
    deleteDashboard: async (id) => { await change({ resource: 'dashboards', method: 'DELETE', id }); },
  }), [change, dashboards, query, read, schema]);
}
