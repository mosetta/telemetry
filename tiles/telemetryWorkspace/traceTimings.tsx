import { useEffect, useRef, useState, type ReactElement } from 'react';
import { quoteTelemetryValue } from '../../server/src/query';
import { validTraceId } from '../../src/telemetry/traceWaterfallModel';
import { RecentTracesList } from './recentTracesList';
import { TraceWaterfall } from './traceWaterfall';
import { useMqlBatch } from './useMqlBatch';

export { validTraceId };

function SearchIcon(): ReactElement {
  return (
    <svg className="tel-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </svg>
  );
}

function ListIcon(): ReactElement {
  return (
    <svg className="tel-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M3 4h10M3 8h10M3 12h6" />
    </svg>
  );
}

export function TraceTimings({ endpoint, traceId, onInspect }: {
  readonly endpoint: string;
  readonly traceId: string;
  readonly onInspect: (id: string) => void;
}): ReactElement {
  const [draft, setDraft] = useState(traceId);
  const [showRecent, setShowRecent] = useState(false);
  const summary = useRef<HTMLElement>(null);
  const valid = validTraceId(draft.trim());
  const query = validTraceId(traceId) ? [{ id: 'timings', q: 'last=14d traceId=' + quoteTelemetryValue(traceId) + ' | limit 200' }] : [];
  const result = useMqlBatch(endpoint, query);
  const item = result.results[0];

  useEffect(() => {
    if (traceId) summary.current?.focus();
  }, [traceId]);

  return (
    <details className="tel-timings"
             open={Boolean(traceId)}>
      <summary ref={summary}>Trace waterfall</summary>
      <form className="tel-workspace__toolbar"
            onSubmit={(event) => {
              event.preventDefault();
              if (valid) onInspect(draft.trim());
            }}>
        <label htmlFor="telemetry-trace-id">Trace ID</label>
        <input className="tel-bar__input"
               id="telemetry-trace-id"
               placeholder="Paste x-mosetta-trace-id"
               autoComplete="off"
               value={draft}
               aria-invalid={Boolean(draft) && !valid}
               onChange={(event) => setDraft(event.target.value)} />
        <button type="submit"
                className="tel-btn"
                data-test-id="telemetry-trace-inspect-btn"
                disabled={!valid}>
          <SearchIcon />
          Inspect trace
        </button>
        <button type="button"
                className={`tel-btn${showRecent ? ' tel-btn--active' : ''}`}
                aria-expanded={showRecent}
                data-test-id="telemetry-toggle-recent-traces"
                onClick={() => setShowRecent((open) => !open)}>
          <ListIcon />
          {showRecent ? 'Hide slow traces' : 'Recent slow traces'}
        </button>
      </form>
      {draft && !valid ? (
        <p className="tel-error">Use up to 64 letters, digits, dots, underscores, colons or hyphens.</p>
      ) : null}
      {showRecent ? (
        <div className="tel-workspace__sections">
          <RecentTracesList endpoint={endpoint}
                            selectedTraceId={traceId}
                            onSelect={(selected) => {
                              setDraft(selected);
                              setShowRecent(false);
                              onInspect(selected);
                            }} />
        </div>
      ) : null}
      {result.loading ? <p role="status">Loading timings…</p> : null}
      {result.error || item?.error ? <p role="alert" className="tel-error">Unable to load trace timings.</p> : null}
      {item?.dataset?.kind === 'events' && draft.trim() === traceId ? (
        <TraceWaterfall traceId={traceId} dataset={item.dataset} />
      ) : null}
    </details>
  );
}
