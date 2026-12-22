import { useEffect, useRef, useState, type ReactElement } from 'react';
import { quoteTelemetryValue, type TTelemetryDataset } from '../../server/src/query';
import type { ITelemetryEvent } from '../../server/src/types';
import { printableCell } from './telemetryWorkspaceModel';
import { useMqlBatch } from './useMqlBatch';

export function validTraceId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,64}$/.test(value);
}

// RequestTrace.step defaults to elapsed time since its trace started.
const checkpoints = new Set(['ssr.render', 'ssr.degraded', 'action.call', 'action.ok', 'action.error']);

interface ITiming {
  readonly label: string;
  readonly duration: number;
  readonly offset?: number;
}

function milliseconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// Only render fixed operation labels and numeric timings. Trace rows may also
// contain error messages, stack frames and arbitrary application attributes.
function timing(event: ITelemetryEvent): ITiming | null {
  const { name, stage, attrs, durationMs: duration } = event;
  if (!milliseconds(duration)) return null;
  if (name === 'workbench.action.end' && stage === 'action') return { label: 'Workbench action', duration, offset: 0 };
  if (name === 'request.end' && stage === 'edge') return { label: 'Request', duration, offset: 0 };
  if (stage !== 'action' && stage !== 'ssr') return null;
  if (checkpoints.has(name)) return { label: name + ' (elapsed)', duration };
  const custom = stage === 'action' && name === 'action.phase';
  if (!custom && name !== 'runner.phase' && !(name === 'workbench.action.phase' && stage === 'action')) return null;
  const { phase, offsetMs } = attrs;
  if (typeof phase !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,95}$/.test(phase)) return null;
  if (custom) return { label: 'app.' + phase, duration };
  const label = name === 'runner.phase' ? 'runner.' + phase : phase;
  return { label, duration, ...(milliseconds(offsetMs) ? { offset: offsetMs } : {}) };
}

type TEvents = Extract<TTelemetryDataset, { kind: 'events' }>;

function Timeline({ traceId, dataset }: { readonly traceId: string; readonly dataset: TEvents }): ReactElement {
  const rows = dataset.rows.filter(event => event.traceId === traceId)
    .map(timing).filter((row): row is ITiming => row !== null)
    .sort((a, b) => (a.offset ?? Infinity) - (b.offset ?? Infinity) || b.duration - a.duration);
  const extent = Math.max(1, ...rows.map(row => row.offset === undefined ? 0 : row.offset + row.duration));
  return (
    <>
      {dataset.hasMore ? <p className="tel-subtitle">Only the latest 200 events are included.</p> : null}
      {!rows.length ? <p className="tel-empty">No recorded timings for this trace in the last 14 days.</p> : (
        <>
          <p className="tel-subtitle">Phases can overlap. Elapsed values run from the start of the trace. A dash means no phase start was recorded.</p>
          <div className="tel-table-wrap">
            <table className="tel-table tel-timings__table"
                   aria-label="Trace timings"
                   data-test-id="telemetry-trace-timings">
              <thead><tr><th>Phase</th><th>Start</th><th>Duration</th><th>Timeline</th></tr></thead>
              <tbody>
                {rows.map(({ label, duration, offset }, index) => (
                  <tr key={index}>
                    <td>{label}</td>
                    <td>{offset === undefined ? '—' : '+' + printableCell(offset) + ' ms'}</td>
                    <td>{printableCell(duration)} ms</td>
                    <td>{offset !== undefined ? (
                      <svg width="100%"
                           height="9"
                           aria-hidden="true">
                        <rect width="100%" height="9" fill="var(--nc-surface-2)" />
                        <rect x={100 * offset / extent + '%'}
                              width={100 * duration / extent + '%'}
                              height="9"
                              rx="2"
                              fill="var(--nc-accent)" />
                      </svg>
                    ) : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

export function TraceTimings({ endpoint, traceId, onInspect }: {
  readonly endpoint: string;
  readonly traceId: string;
  readonly onInspect: (id: string) => void;
}): ReactElement {
  const [draft, setDraft] = useState(traceId);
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
      <summary ref={summary}>Trace timings</summary>
      <form className="tel-workspace__toolbar"
            onSubmit={event => {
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
               onChange={event => setDraft(event.target.value)} />
        <button type="submit"
                className="tel-btn"
                disabled={!valid}>Inspect trace</button>
      </form>
      {draft && !valid ? <p className="tel-error">Use up to 64 letters, digits, dots, underscores, colons or hyphens.</p> : null}
      {result.loading ? <p role="status">Loading timings…</p> : null}
      {result.error || item?.error ? <p role="alert" className="tel-error">Unable to load trace timings.</p> : null}
      {item?.dataset?.kind === 'events' && draft.trim() === traceId ? <Timeline traceId={traceId} dataset={item.dataset} /> : null}
    </details>
  );
}
