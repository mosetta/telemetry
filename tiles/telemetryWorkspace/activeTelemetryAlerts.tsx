import { useTelemetryPort } from './telemetryPort';
import { Errors } from '@mosetta/core';
import { TELEMETRY_MANAGE_PERMISSION } from '@mosetta/telemetry/management';
import type { IActiveTelemetryAlert } from '@mosetta/telemetry/management';
import { useEffect, useState } from 'react';
import type { IProjectInfo } from '../workbench/projectInfo';
import { telemetryHref, type ITelemetryLocation } from './telemetryWorkspaceModel';

const ALERT_REFRESH_MS = 60_000;
const EMPTY_ALERTS: readonly IActiveTelemetryAlert[] = [];

export interface IActiveTelemetryState {
  readonly alerts: readonly IActiveTelemetryAlert[];
  readonly loading: boolean;
  readonly refresh: () => void;
  readonly error: string | null;
}

export function canManageTelemetry(project: IProjectInfo): boolean {
  return project.may?.some(({ permission, scopeId }) => scopeId === '*'
    && (permission === '*' || permission === TELEMETRY_MANAGE_PERMISSION || permission === 'content.edit')) ?? false;
}

export function useActiveTelemetryAlerts(endpoint?: string): IActiveTelemetryState {
  const [snapshot, setSnapshot] = useState<{ endpoint: string; alerts: readonly IActiveTelemetryAlert[]; error: string | null } | null>(null);
  const [revision, setRevision] = useState(0);
  const client = useTelemetryPort(endpoint);
  useEffect(() => {
    if (!endpoint) return undefined;
    const ctrl = new AbortController();
    let fetching = false;
    const refresh = (): void => {
      if (fetching || ctrl.signal.aborted) return;
      fetching = true;
      void client.activeAlerts(ctrl.signal).then(
        (alerts) => {
          if (!ctrl.signal.aborted) setSnapshot({ endpoint, alerts, error: null });
        },
        (error: unknown) => {
          if (!ctrl.signal.aborted) setSnapshot({ endpoint, alerts: EMPTY_ALERTS, error: Errors.toError(error).message });
        },
      ).finally(() => {
        fetching = false;
      });
    };
    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, ALERT_REFRESH_MS);
    return () => {
      ctrl.abort(); clearInterval(timer);
    };
  }, [client, endpoint, revision]);
  const current = endpoint && snapshot?.endpoint === endpoint ? snapshot : null;
  return {
    alerts: current?.alerts ?? EMPTY_ALERTS,
    error: current?.error ?? null,
    loading: Boolean(endpoint && !current),
    refresh: () => setRevision((value) => value + 1),
  };
}

export function alertQueryHref(location: ITelemetryLocation, alert: IActiveTelemetryAlert): string {
  return telemetryHref(location, 'explorer', { q: alert.query, window: alert.rule.window });
}
