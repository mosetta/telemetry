import { Select } from '@mosetta/ui';
import '@mosetta/ui/select.css';
import { useMemo, useState, type ReactElement } from 'react';
import {
  extractRecentTraces,
  filterRecentTraces,
  formatWaterfallMs,
  recentTracesMqlQuery,
  type IRecentTracesFilter,
  type TRecentTracesFilterKind,
  type TRecentTracesSort,
} from '../../src/telemetry/traceWaterfallModel';
import { WorkbenchSkeleton } from '../content/workbenchSkeleton';
import { useMqlBatch } from './useMqlBatch';

const WINDOW_OPTIONS = [
  { value: '1h', label: 'Last 1h' },
  { value: '24h', label: 'Last 24h' },
  { value: '7d', label: 'Last 7d' },
  { value: '14d', label: 'Last 14d' },
] as const;

const KIND_OPTIONS: ReadonlyArray<{ readonly value: TRecentTracesFilterKind; readonly label: string }> = [
  { value: 'all', label: 'All traces' },
  { value: 'ssr', label: 'SSR' },
  { value: 'action', label: 'ServerActions' },
  { value: 'workbench', label: 'Workbench' },
  { value: 'errors', label: 'Errors only' },
];

const DURATION_OPTIONS = [
  { value: '0', label: 'Any duration' },
  { value: '100', label: '≥\u00A0100\u00A0ms' },
  { value: '300', label: '≥\u00A0300\u00A0ms' },
  { value: '1000', label: '≥\u00A01\u00A0s' },
] as const;

const SORT_OPTIONS: ReadonlyArray<{ readonly value: TRecentTracesSort; readonly label: string }> = [
  { value: 'slowest', label: 'Slowest first' },
  { value: 'newest', label: 'Latest first' },
];

function RefreshIcon(): ReactElement {
  return (
    <svg className="tel-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7" />
      <path d="M13.5 2.5v3h-3" />
    </svg>
  );
}

function formatTraceTime(ts: string): string {
  const parsed = Date.parse(ts);
  if (!Number.isFinite(parsed)) return ts;
  return new Date(parsed).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function RecentTracesList({ endpoint, selectedTraceId, onSelect }: {
  readonly endpoint: string;
  readonly selectedTraceId?: string;
  readonly onSelect: (traceId: string) => void;
}): ReactElement {
  const [window, setWindow] = useState<string>('24h');
  const [kind, setKind] = useState<TRecentTracesFilterKind>('all');
  const [minDurationMs, setMinDurationMs] = useState<number>(0);
  const [sort, setSort] = useState<TRecentTracesSort>('slowest');
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);

  const queries = useMemo(() => [{ id: 'recent-traces', q: recentTracesMqlQuery(window) }], [window]);
  const result = useMqlBatch(endpoint, queries, revision);
  const item = result.results[0];
  const dataset = item?.dataset;
  const rows = dataset?.kind === 'events' ? dataset.rows : [];

  const traces = useMemo(() => extractRecentTraces(rows), [rows]);
  const filter: IRecentTracesFilter = useMemo(
    () => ({ kind, minDurationMs, search, sort }),
    [kind, minDurationMs, search, sort],
  );
  const filtered = useMemo(() => filterRecentTraces(traces, filter), [traces, filter]);
  const maxDuration = useMemo(() => Math.max(1, ...filtered.map((t) => t.durationMs)), [filtered]);

  return (
    <section className="tel-traces"
             data-test-id="telemetry-recent-traces"
             aria-busy={result.loading}>
      <div className="tel-traces__filters">
        <Select value={window}
                ariaLabel="Traces time range"
                testId="telemetry-traces-window"
                options={[...WINDOW_OPTIONS]}
                onChange={setWindow} />
        <Select value={kind}
                ariaLabel="Trace type filter"
                testId="telemetry-traces-kind"
                options={[...KIND_OPTIONS]}
                onChange={(val) => setKind(val as TRecentTracesFilterKind)} />
        <Select value={String(minDurationMs)}
                ariaLabel="Minimum trace duration"
                testId="telemetry-traces-threshold"
                options={[...DURATION_OPTIONS]}
                onChange={(val) => setMinDurationMs(Number(val) || 0)} />
        <Select value={sort}
                ariaLabel="Sort traces"
                testId="telemetry-traces-sort"
                options={[...SORT_OPTIONS]}
                onChange={(val) => setSort(val as TRecentTracesSort)} />
        <input type="search"
               className="tel-bar__input tel-traces__search"
               data-test-id="telemetry-traces-search"
               aria-label="Filter traces by route, action or trace ID"
               placeholder="Filter route, action or trace ID…"
               value={search}
               onChange={(e) => setSearch(e.target.value)} />
        <button type="button"
                className="tel-btn"
                data-test-id="telemetry-traces-refresh"
                onClick={() => setRevision((v) => v + 1)}>
          <RefreshIcon />
          Refresh
        </button>
      </div>

      {result.loading ? <WorkbenchSkeleton variant="telemetry" label="Loading recent traces" rows={4} /> : null}
      {result.error || item?.error ? (
        <p className="tel-error" role="alert">Unable to load recent traces.</p>
      ) : null}

      {!result.loading && !result.error && !item?.error ? (
        filtered.length === 0 ? (
          <p className="tel-empty" data-test-id="telemetry-traces-empty">
            No matching traces in this window.
          </p>
        ) : (
          <div className="tel-table-wrap">
            <table className="tel-table tel-traces__table"
                   aria-label="Recent slow traces"
                   data-test-id="telemetry-recent-traces-table">
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Route / Action</th>
                  <th>Status</th>
                  <th>Duration</th>
                  <th>Time</th>
                  <th>Trace</th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, 30).map((trace) => {
                  const selected = trace.traceId === selectedTraceId;
                  const layerClass = trace.isError
                    ? 'tel-wf__layer--error'
                    : trace.kind === 'ssr'
                      ? 'tel-wf__layer--ssr'
                      : 'tel-wf__layer--action';
                  return (
                    <tr key={trace.traceId}
                        className={`tel-wf__row${trace.isError ? ' tel-wf__row--error' : ''}`}
                        data-test-id="telemetry-recent-trace-row"
                        data-trace-id={trace.traceId}
                        data-selected={selected ? 'true' : undefined}
                        onClick={() => onSelect(trace.traceId)}>
                      <td>
                        <span className={`tel-wf__pill ${layerClass}`}>
                          <span className="tel-wf__dot" />
                          {trace.kind === 'ssr' ? 'SSR' : trace.kind === 'workbench' ? 'Workbench' : 'Action'}
                        </span>
                      </td>
                      <td>
                        <div className="tel-traces__route" title={trace.label}>{trace.label}</div>
                      </td>
                      <td>
                        <span className={`tel-badge${trace.isError ? ' tel-badge--error' : ''}`}>
                          {trace.statusCode > 0 ? trace.statusCode : trace.isError ? 'ERR' : 'OK'}
                        </span>
                      </td>
                      <td>
                        <div className="tel-traces__dur-cell">
                          <span>{formatWaterfallMs(trace.durationMs)}</span>
                          <svg className={`tel-traces__mini-bar ${layerClass}`}
                               viewBox="0 0 100 7"
                               aria-hidden="true">
                            <rect className="tel-wf__track-bg" width="100" height="7" rx="3" />
                            <rect className="tel-wf__bar"
                                  width={Math.max(4, (100 * trace.durationMs) / maxDuration)}
                                  height="7"
                                  rx="3" />
                          </svg>
                        </div>
                      </td>
                      <td className="tel-date-cell">{formatTraceTime(trace.ts)}</td>
                      <td>
                        <button type="button"
                                className="tel-btn tel-btn--sm"
                                data-test-id="telemetry-recent-trace-open"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelect(trace.traceId);
                                }}>
                          {trace.traceId.length > 12 ? `${trace.traceId.slice(0, 12)}…` : trace.traceId}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : null}
    </section>
  );
}
