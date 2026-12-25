import { useMemo, useState, type ReactElement } from 'react';
import type { TTelemetryDataset } from '../../server/src/query';
import {
  buildTraceWaterfall,
  formatWaterfallMs,
  visibleWaterfallSpans,
  WATERFALL_LAYERS,
  type IWaterfallSpan,
  type TWaterfallLayer,
} from '../../src/telemetry/traceWaterfallModel';
import { TraceSpanInspector } from './traceSpanInspector';

type TEventsDataset = Extract<TTelemetryDataset, { kind: 'events' }>;

function ChevronIcon({ expanded }: { readonly expanded: boolean }): ReactElement {
  return (
    <svg className="tel-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      {expanded ? <path d="M4.5 6.5 8 10l3.5-3.5" /> : <path d="M6.5 4.5 10 8l-3.5 3.5" />}
    </svg>
  );
}

function ExpandIcon(): ReactElement {
  return (
    <svg className="tel-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M4 6l4-3 4 3M4 10l4 3 4-3" />
    </svg>
  );
}

function CollapseIcon(): ReactElement {
  return (
    <svg className="tel-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M4 3.5l4 3 4-3M4 12.5l4-3 4 3" />
    </svg>
  );
}

function formatStartCell(span: IWaterfallSpan): string {
  if (span.offsetMs === undefined) return '—';
  return `${span.offsetSource === 'estimated' ? '~+' : '+'}${formatWaterfallMs(span.offsetMs)}`;
}

function WaterfallBar({ span, totalDurationMs, ticks }: {
  readonly span: IWaterfallSpan;
  readonly totalDurationMs: number;
  readonly ticks: readonly { readonly percent: number }[];
}): ReactElement | null {
  if (span.offsetMs === undefined) return null;
  const extent = Math.max(1, totalDurationMs);
  const xPct = Math.min(100, Math.max(0, (100 * span.offsetMs) / extent));
  const rawWidthPct = (100 * span.durationMs) / extent;
  const widthPct = Math.min(100 - xPct, Math.max(span.durationMs > 0 ? 0.6 : 0.3, rawWidthPct));
  const layerClass = span.isError ? 'tel-wf__layer--error' : `tel-wf__layer--${span.layer}`;
  const barClasses = [
    'tel-wf__bar',
    span.isCritical ? 'tel-wf__bar--critical' : '',
    span.offsetSource === 'estimated' ? 'tel-wf__bar--estimated' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={`tel-wf__track-wrap ${layerClass}`}>
      <svg className="tel-wf__svg"
           aria-hidden="true">
        <rect className="tel-wf__track-bg" width="100%" height="14" rx="3" />
        {ticks.slice(1, -1).map(({ percent }) => (
          <line key={percent}
                className="tel-wf__gridline"
                x1={`${percent}%`}
                x2={`${percent}%`}
                y1="0"
                y2="14" />
        ))}
        <rect className={barClasses}
              data-layer={span.layer}
              data-critical={span.isCritical ? 'true' : undefined}
              x={`${xPct}%`}
              y="1"
              width={`${widthPct}%`}
              height="12"
              rx="2.5" />
      </svg>
    </div>
  );
}

export function TraceWaterfall({ traceId, dataset }: {
  readonly traceId: string;
  readonly dataset: TEventsDataset;
}): ReactElement {
  const waterfall = useMemo(() => buildTraceWaterfall(traceId, dataset.rows), [traceId, dataset.rows]);
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [activeLayer, setActiveLayer] = useState<TWaterfallLayer | null>(null);
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);

  const visibleSpans = useMemo(
    () => visibleWaterfallSpans(waterfall.spans, { collapsedIds, activeLayer }),
    [waterfall.spans, collapsedIds, activeLayer],
  );
  const selectedSpan = useMemo(
    () => waterfall.spans.find((s) => s.id === selectedSpanId) ?? null,
    [waterfall.spans, selectedSpanId],
  );
  const parentIds = useMemo(
    () => waterfall.spans.filter((s) => s.childrenCount > 0).map((s) => s.id),
    [waterfall.spans],
  );

  function toggleCollapse(id: string): void {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  return (
    <div className="tel-wf"
         data-test-id="telemetry-trace-waterfall"
         data-trace-id={traceId}>
      {dataset.hasMore ? <p className="tel-subtitle">Only the latest 200 events are included.</p> : null}
      {waterfall.spans.length === 0 ? (
        <p className="tel-empty">No recorded timings for this trace in the last 14 days.</p>
      ) : (
        <>
          <div className="tel-wf__summary">
            <div className="tel-wf__stats">
              <span className="tel-wf__stat">
                Total <strong>{formatWaterfallMs(waterfall.totalDurationMs)}</strong>
              </span>
              <span className="tel-wf__stat">
                Spans <strong>{waterfall.spans.length}</strong>
              </span>
              <span className="tel-wf__stat">
                Critical path <strong>{formatWaterfallMs(waterfall.criticalDurationMs)}</strong>
              </span>
              {waterfall.errorCount > 0 ? (
                <span className="tel-wf__stat tel-wf__stat--error">
                  Errors <strong>{waterfall.errorCount}</strong>
                </span>
              ) : null}
            </div>
            {parentIds.length > 0 ? (
              <div className="tel-wf__actions">
                <button type="button"
                        className="tel-btn tel-btn--sm"
                        data-test-id="telemetry-waterfall-expand-all"
                        onClick={() => setCollapsedIds(new Set())}>
                  <ExpandIcon />
                  Expand all
                </button>
                <button type="button"
                        className="tel-btn tel-btn--sm"
                        data-test-id="telemetry-waterfall-collapse-all"
                        onClick={() => setCollapsedIds(new Set(parentIds))}>
                  <CollapseIcon />
                  Collapse all
                </button>
              </div>
            ) : null}
          </div>

          <div className="tel-wf__legend"
               role="group"
               aria-label="Filter spans by layer"
               data-test-id="telemetry-waterfall-legend">
            {WATERFALL_LAYERS.filter(({ layer }) => waterfall.layerCounts[layer] > 0).map(({ layer, label }) => {
              const isActive = activeLayer === layer;
              return (
                <button key={layer}
                        type="button"
                        className={`tel-wf__legend-btn tel-wf__layer--${layer}${isActive ? ' tel-wf__legend-btn--active' : ''}`}
                        aria-pressed={isActive}
                        data-test-id="telemetry-waterfall-layer-filter"
                        data-layer={layer}
                        onClick={() => setActiveLayer(isActive ? null : layer)}>
                  <span className="tel-wf__dot" />
                  <span>{label}</span>
                  <span className="tel-wf__num--muted">({waterfall.layerCounts[layer]})</span>
                </button>
              );
            })}
          </div>

          {waterfall.hasEstimatedOffsets ? (
            <p className="tel-subtitle">
              Spans prefixed with ~+ have start offsets estimated from event timestamps. Click any span to inspect details.
            </p>
          ) : (
            <p className="tel-subtitle">
              Phases can overlap. Click any span to inspect attributes, status and CLI log command.
            </p>
          )}

          <div className="tel-wf__table-wrap">
            <table className="tel-wf__table"
                   aria-label="Trace timings"
                   data-test-id="telemetry-trace-timings">
              <colgroup>
                <col className="tel-wf__col-phase" />
                <col className="tel-wf__col-start" />
                <col className="tel-wf__col-dur" />
                <col className="tel-wf__col-bar" />
              </colgroup>
              <thead>
                <tr>
                  <th>Phase</th>
                  <th>Start</th>
                  <th>Duration</th>
                  <th>
                    <div className="tel-wf__ruler"
                         data-test-id="telemetry-waterfall-ruler"
                         aria-label="Timeline scale">
                      {waterfall.ticks.map((tick) => (
                        <span key={tick.percent}>{tick.label}</span>
                      ))}
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleSpans.map((span) => {
                  const hasChildren = span.childrenCount > 0;
                  const collapsed = collapsedIds.has(span.id);
                  const selected = span.id === selectedSpanId;
                  const layerClass = span.isError ? 'tel-wf__layer--error' : `tel-wf__layer--${span.layer}`;
                  return (
                    <tr key={span.id}
                        className={`tel-wf__row${span.isError ? ' tel-wf__row--error' : ''}`}
                        data-test-id="telemetry-waterfall-row"
                        data-span-id={span.id}
                        data-layer={span.layer}
                        data-depth={span.depth}
                        data-critical={span.isCritical ? 'true' : undefined}
                        data-selected={selected ? 'true' : undefined}
                        aria-selected={selected}
                        onClick={() => setSelectedSpanId(selected ? null : span.id)}>
                      <td>
                        <div className="tel-wf__phase-cell"
                             style={{ paddingInlineStart: `${span.depth * 18}px` }}>
                          {hasChildren ? (
                            <button type="button"
                                    className="tel-wf__chevron"
                                    aria-expanded={!collapsed}
                                    aria-label={collapsed ? `Expand ${span.label}` : `Collapse ${span.label}`}
                                    data-test-id="telemetry-waterfall-toggle"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleCollapse(span.id);
                                    }}>
                              <ChevronIcon expanded={!collapsed} />
                            </button>
                          ) : (
                            <span className="tel-wf__chevron-spacer" aria-hidden="true" />
                          )}
                          <span className={`tel-wf__dot ${layerClass}`} aria-hidden="true" />
                          <button type="button"
                                  className="tel-wf__label-btn"
                                  data-test-id="telemetry-waterfall-label"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedSpanId(selected ? null : span.id);
                                  }}>
                            <span className="tel-wf__label-text" title={span.label}>{span.label}</span>
                          </button>
                          {span.isCritical && span.depth > 0 ? (
                            <span className="tel-wf__crit-tag">crit</span>
                          ) : null}
                        </div>
                      </td>
                      <td className={`tel-wf__num${span.offsetMs === undefined ? ' tel-wf__num--muted' : ''}`}>
                        {formatStartCell(span)}
                      </td>
                      <td className="tel-wf__num">{formatWaterfallMs(span.durationMs)}</td>
                      <td>
                        <WaterfallBar span={span}
                                      totalDurationMs={waterfall.totalDurationMs}
                                      ticks={waterfall.ticks} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {selectedSpan ? (
            <TraceSpanInspector span={selectedSpan}
                                traceId={traceId}
                                totalDurationMs={waterfall.totalDurationMs}
                                onClose={() => setSelectedSpanId(null)} />
          ) : null}
        </>
      )}
    </div>
  );
}
