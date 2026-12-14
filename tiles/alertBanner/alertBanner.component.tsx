import { Errors } from '@mosetta/core';
import { defineComponentSide, Link, useExtensionContext, useIsPreviewMode } from '@mosetta/react';
import { useState, type ReactElement } from 'react';
import { useProjectInfo } from '../workbench/projectInfo';
import { useSelectedScope } from '../workbench/selectedScope';
import { alertQueryHref, canManageTelemetry, useActiveTelemetryAlerts } from '../telemetryWorkspace/activeTelemetryAlerts';
import { useTelemetryPort } from '../telemetryWorkspace/telemetryPort';
import { canvasHref, printableCell, telemetryHref } from '../telemetryWorkspace/telemetryWorkspaceModel';
import './alerts.css';

const MUTE_DURATION_MS = 60 * 60_000;

function CriticalAlerts({ base }: { readonly base: string }): ReactElement | null {
  const project = useProjectInfo();
  const scopeId = useSelectedScope();
  const location = { base, scopeId };
  const client = useTelemetryPort();
  const active = useActiveTelemetryAlerts(base);
  const [muting, setMuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alerts = active.alerts.filter(({ rule }) => rule.severity === 'critical');
  const alert = alerts[0];
  if (!alert) return null;
  const canvas = canvasHref(location, project.pages, {
    pageId: alert.pageId ?? '', route: alert.route ?? '', nodeId: alert.nodeId ?? '',
  });
  async function mute(): Promise<void> {
    setMuting(true);
    setError(null);
    try {
      await client.saveAlert({ mutedUntilMs: Date.now() + MUTE_DURATION_MS }, alert.rule.id);
      active.refresh();
    } catch (reason) {
      setError(Errors.toError(reason).message);
    } finally {
      setMuting(false);
    }
  }

  return (
    <aside className="tel-alert-banner"
           aria-busy={muting}
           data-test-id="telemetry-alert-banner">
      <div>
        <strong>{alert.rule.name}</strong>
        <p>{`${printableCell(alert.value)} over ${alert.rule.window}`}
          {alerts.length > 1 ? `\u00A0· ${alerts.length}\u00A0critical alerts` : ''}</p>
        {error ? <p role="alert">{error}</p> : null}
      </div>
      <div className="tel-workspace__toolbar">
        {canvas ? <Link className="tel-btn"
                        href={canvas}>{alert.nodeId ? 'Open block in Canvas' : 'Open page in Canvas'}</Link> : null}
        <Link className="tel-btn"
              href={alertQueryHref(location, alert)}>Open query</Link>
        {alerts.length > 1 ? <Link className="tel-btn"
                                   href={telemetryHref(location, 'alerts')}>All alerts</Link> : null}
        {canManageTelemetry(project) ? (
          <button type="button"
                  className="tel-btn"
                  disabled={muting}
                  data-test-id="telemetry-alert-banner-mute"
                  onClick={() => void mute()}>Mute for 1h</button>
        ) : null}
      </div>
    </aside>
  );
}

function AlertBanner(): ReactElement | null {
  const context = useExtensionContext<{ base: string; signedIn: boolean }>();
  const preview = useIsPreviewMode();
  return !preview && context?.signedIn ? <CriticalAlerts base={context.base} /> : null;
}

export default defineComponentSide({
  Component: AlertBanner,
  extendsSlot: { target: 'workbench.home.banners', order: 10 },
  defaultSettings() { return {}; },
});
