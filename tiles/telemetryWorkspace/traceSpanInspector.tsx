import { useState, type ReactElement } from 'react';
import {
  formatWaterfallMs,
  traceLogsCommand,
  WATERFALL_LAYERS,
  type IWaterfallSpan,
} from '../../src/telemetry/traceWaterfallModel';

function CopyIcon(): ReactElement {
  return (
    <svg className="tel-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="5" y="5" width="8" height="8" rx="1.5" />
      <path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11" />
    </svg>
  );
}

function CloseIcon(): ReactElement {
  return (
    <svg className="tel-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function formatOffsetValue(span: IWaterfallSpan): string {
  if (span.offsetMs === undefined) return '—';
  const prefix = span.offsetSource === 'estimated' ? '~+' : '+';
  return `${prefix}${formatWaterfallMs(span.offsetMs)}`;
}

function copyText(text: string, onCopied: () => void): void {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).then(onCopied, () => undefined);
    return;
  }
  onCopied();
}

export function TraceSpanInspector({ span, traceId, totalDurationMs, onClose }: {
  readonly span: IWaterfallSpan;
  readonly traceId: string;
  readonly totalDurationMs: number;
  readonly onClose: () => void;
}): ReactElement {
  const [copiedCmd, setCopiedCmd] = useState(false);
  const layerMeta = WATERFALL_LAYERS.find((item) => item.layer === span.layer);
  const sharePct = totalDurationMs > 0 ? Math.min(100, Math.round((span.durationMs / totalDurationMs) * 1000) / 10) : 0;
  const endMs = span.offsetMs !== undefined ? span.offsetMs + span.durationMs : undefined;
  const logsCmd = traceLogsCommand(traceId);
  const layerClass = span.isError ? 'tel-wf__layer--error' : `tel-wf__layer--${span.layer}`;

  return (
    <aside className="tel-wf__inspector"
           aria-label="Span inspector"
           data-test-id="telemetry-span-inspector"
           data-span-id={span.id}>
      <div className="tel-wf__inspector-head">
        <div className="tel-wf__inspector-title">
          <span className={`tel-wf__pill ${layerClass}`}
                data-test-id="telemetry-span-inspector-layer">
            <span className="tel-wf__dot" />
            {layerMeta?.label ?? span.layer}
          </span>
          <h3>{span.label}</h3>
          {span.statusCode > 0 ? (
            <span className={`tel-badge${span.statusCode >= 400 ? ' tel-badge--error' : ''}`}>
              HTTP{'\u00A0'}{span.statusCode}
            </span>
          ) : null}
          {span.isCritical ? <span className="tel-wf__crit-tag">Critical path</span> : null}
          {span.offsetSource === 'estimated' ? <span className="tel-badge tel-badge--warn">Estimated start</span> : null}
        </div>
        <button type="button"
                className="tel-btn tel-btn--sm"
                data-test-id="telemetry-span-inspector-close"
                onClick={onClose}>
          <CloseIcon />
          Close
        </button>
      </div>

      <div className="tel-wf__inspector-grid">
        <div className="tel-wf__kv">
          <span className="tel-wf__kv-label">Start offset</span>
          <span className="tel-wf__kv-val">{formatOffsetValue(span)}</span>
        </div>
        <div className="tel-wf__kv">
          <span className="tel-wf__kv-label">Duration</span>
          <span className="tel-wf__kv-val">{formatWaterfallMs(span.durationMs)} ({sharePct}%)</span>
        </div>
        <div className="tel-wf__kv">
          <span className="tel-wf__kv-label">End offset</span>
          <span className="tel-wf__kv-val">{endMs !== undefined ? `+${formatWaterfallMs(endMs)}` : '—'}</span>
        </div>
        <div className="tel-wf__kv">
          <span className="tel-wf__kv-label">Event · Stage</span>
          <span className="tel-wf__kv-val">{span.eventName}{'\u00A0'}· {span.stage}</span>
        </div>
        {span.route || span.path ? (
          <div className="tel-wf__kv">
            <span className="tel-wf__kv-label">Route</span>
            <span className="tel-wf__kv-val">{span.route || span.path}</span>
          </div>
        ) : null}
        {span.tile ? (
          <div className="tel-wf__kv">
            <span className="tel-wf__kv-label">Tile</span>
            <span className="tel-wf__kv-val">{span.tile}</span>
          </div>
        ) : null}
      </div>

      {span.errorCode || span.errorMessage ? (
        <div className="tel-error"
             role="note"
             data-test-id="telemetry-span-inspector-error">
          {span.errorCode ? <strong>{span.errorCode}: </strong> : null}
          {span.errorMessage ?? 'Span completed with error status.'}
        </div>
      ) : null}

      {span.safeAttrs.length > 0 ? (
        <div className="tel-table-wrap">
          <table className="tel-table"
                 aria-label="Span attributes"
                 data-test-id="telemetry-span-inspector-attrs">
            <thead>
              <tr>
                <th>Attribute</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {span.safeAttrs.map(({ key, value }) => (
                <tr key={key}>
                  <td className="tel-mono">{key}</td>
                  <td className="tel-mono">{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {logsCmd ? (
        <div className="tel-wf__cli"
             data-test-id="telemetry-span-inspector-cli">
          <code>{logsCmd}</code>
          <button type="button"
                  className={`tel-btn tel-btn--sm${copiedCmd ? ' tel-btn--copied' : ''}`}
                  data-test-id="telemetry-span-copy-cli"
                  onClick={() => copyText(logsCmd, () => {
                    setCopiedCmd(true);
                    setTimeout(() => setCopiedCmd(false), 1800);
                  })}>
            <CopyIcon />
            {copiedCmd ? 'Copied' : 'Copy CLI'}
          </button>
        </div>
      ) : null}
    </aside>
  );
}
