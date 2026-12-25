/**
 * @ui-surface workbench.telemetry-traces — Recent slow traces browser and Trace Waterfall 2.0 profiler
 * @ui-case workbench.telemetry-traces.waterfall-inspect — Traces lists recent slow traces without MQL, renders the layered collapsible waterfall, and opens the span inspector
 */
import { useState, type ReactElement } from 'react';
import { quoteTelemetryValue } from '../../server/src/query';
import { validTraceId } from '../../src/telemetry/traceWaterfallModel';
import { WorkbenchSkeleton } from '../content/workbenchSkeleton';
import { RecentTracesList } from './recentTracesList';
import { telemetryHref, type ITelemetryLocation } from './telemetryWorkspaceModel';
import { TraceWaterfall } from './traceWaterfall';
import { useMqlBatch } from './useMqlBatch';

function SearchIcon(): ReactElement {
  return (
    <svg className="tel-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </svg>
  );
}

export function TelemetryTracesView({ endpoint, location, initialTraceId, goTo }: {
  readonly endpoint: string;
  readonly location: ITelemetryLocation;
  readonly initialTraceId: string;
  readonly goTo: (href: string) => void;
}): ReactElement {
  const [traceId, setTraceId] = useState(validTraceId(initialTraceId) ? initialTraceId : '');
  const [draft, setDraft] = useState(traceId);
  const valid = validTraceId(draft.trim());
  const query = validTraceId(traceId)
    ? [{ id: 'timings', q: 'last=14d traceId=' + quoteTelemetryValue(traceId) + ' | limit 200' }]
    : [];
  const result = useMqlBatch(endpoint, query);
  const item = result.results[0];

  function openTrace(nextId: string): void {
    setTraceId(nextId);
    setDraft(nextId);
    goTo(telemetryHref(location, 'traces', nextId ? { trace: nextId } : undefined));
  }

  return (
    <section className="tel-block"
             data-test-id="telemetry-traces-view">
      <div className="tel-workspace__sections">
        <form className="tel-bar"
              data-test-id="telemetry-traces-lookup-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (valid) openTrace(draft.trim());
              }}>
          <div className="tel-workspace__toolbar">
            <label htmlFor="telemetry-traces-id-input">Inspect trace by ID</label>
            <input id="telemetry-traces-id-input"
                   className="tel-bar__input"
                   placeholder="Paste x-mosetta-trace-id"
                   autoComplete="off"
                   value={draft}
                   aria-invalid={Boolean(draft) && !valid}
                   onChange={(event) => setDraft(event.target.value)} />
            <button type="submit"
                    className="tel-btn tel-btn--active"
                    data-test-id="telemetry-traces-lookup-btn"
                    disabled={!valid}>
              <SearchIcon />
              Inspect trace
            </button>
          </div>
          {draft && !valid ? (
            <p className="tel-error">Use up to 64 letters, digits, dots, underscores, colons or hyphens.</p>
          ) : null}
        </form>

        {traceId ? (
          <section className="tel-card"
                   data-test-id="telemetry-traces-waterfall-card">
            <div className="tel-card__head">
              <h2 className="tel-card__title">Trace{'\u00A0'}· <span className="tel-mono">{traceId}</span></h2>
            </div>
            {result.loading ? <WorkbenchSkeleton variant="telemetry" label="Loading trace waterfall" rows={4} /> : null}
            {result.error || item?.error ? (
              <p role="alert" className="tel-error">Unable to load trace timings.</p>
            ) : null}
            {item?.dataset?.kind === 'events' ? (
              <TraceWaterfall traceId={traceId} dataset={item.dataset} />
            ) : null}
          </section>
        ) : null}

        <section className="tel-card"
                 data-test-id="telemetry-traces-recent-card">
          <div className="tel-card__head">
            <h2 className="tel-card__title">Recent slow traces</h2>
            <span className="tel-card__meta">Select any request to open its full waterfall without writing MQL.</span>
          </div>
          <RecentTracesList endpoint={endpoint}
                            selectedTraceId={traceId}
                            onSelect={openTrace} />
        </section>
      </div>
    </section>
  );
}
