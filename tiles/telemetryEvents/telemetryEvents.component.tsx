/**
 * @ui-surface workbench.telemetry-events — Telemetry live event stream table
 * @ui-case workbench.telemetry-events.table-and-live-tail — Events view loads rows, expands row details, appends field filter to query, toggles live tail refresh, and surfaces errors
 */
import { Errors } from '@mosetta/core';
import { defineComponentSide, useIsPreviewMode, useSettings } from '@mosetta/react';
import type { ITelemetryQueryResult } from '../../server/src/types';
import { TelemetryTimeRangeParser } from '../../server/src/query';
import { useEffect, useState, type ReactElement } from 'react';
import { useProjectKey } from '../workbench/projectInfo';
import { useTelemetryPort } from '../telemetryWorkspace/telemetryPort';
import { PREVIEW_TELEMETRY_EVENTS } from '../../src/telemetry/telemetryPreviewData';
import {
  telemetryStateStore,
  type TTelemetryWindow,
  useTelemetryQueryState,
} from '../../src/telemetry/telemetryState';
import { TelemetryEventsTable } from './eventsTable';
import { WorkbenchSkeleton } from '../content/workbenchSkeleton';
import '../content/workbenchScale.css';
import '../../src/telemetry/telemetryShared.css';

interface ITelemetryEventsSettings {
  readonly query?: string;
  readonly window?: TTelemetryWindow;
  readonly limit?: number;
  readonly showLiveTail?: boolean;
}

function TelemetryEventsBody({ initialLoading, effectiveResult, expandedIndex, onToggleExpand, onAddFilter }: {
  readonly initialLoading: boolean;
  readonly effectiveResult: ITelemetryQueryResult;
  readonly expandedIndex: number | null;
  readonly onToggleExpand: (idx: number | null) => void;
  readonly onAddFilter: (field: string, value: string) => void;
}): ReactElement {
  if (initialLoading) {
    return <WorkbenchSkeleton variant="telemetry"
                              label="Loading events"
                              rows={5} />;
  }
  return (
    <div className="tel-table-wrap">
      <TelemetryEventsTable events={effectiveResult.events}
                            expandedIndex={expandedIndex}
                            onToggleExpand={onToggleExpand}
                            onAddFilter={onAddFilter} />
    </div>
  );
}

function TelemetryEvents(): ReactElement | null {
  const preview = useIsPreviewMode();
  const settings = useSettings<ITelemetryEventsSettings>();
  const endpoint = useProjectKey();
  const client = useTelemetryPort();
  const { q, rev, isFixed } = useTelemetryQueryState({ query: settings.query, window: settings.window });
  const limit = settings.limit && settings.limit > 0 ? Math.min(500, settings.limit) : 150;

  const [result, setResult] = useState<ITelemetryQueryResult>(() => (
    preview ? PREVIEW_TELEMETRY_EVENTS : { events: [], total: 0, hasMore: false }
  ));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [live, setLive] = useState(false);
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

  useEffect(() => {
    if (preview || !endpoint) return undefined;
    const ctrl = new AbortController();
    const done = telemetryStateStore.beginFetch();

    setLoading(true);
    setError(null);
    client.fetchEvents({ query: q, limit, signal: ctrl.signal })
      .then((data) => {
        setResult(data);
        setExpandedIndex(null);
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        setError(Errors.toError(err).message || 'Failed to load events');
      })
      .finally(() => {
        done();
        if (!ctrl.signal.aborted) setLoading(false);
      });

    return () => {
      ctrl.abort();
      done();
    };
  }, [client, preview, endpoint, q, rev, limit, revision]);

  useEffect(() => {
    if (!live || preview || !endpoint || loading) return undefined;
    const timer = setTimeout(() => setRevision((value) => value + 1), 3000);
    return () => clearTimeout(timer);
  }, [live, preview, endpoint, loading, revision]);

  if (!preview && !endpoint) return null;

  const effectiveResult = preview ? PREVIEW_TELEMETRY_EVENTS : result;
  const initialLoading = !preview && loading && effectiveResult.events.length === 0;
  const addFilter = (field: string, value: string): void => {
    if (preview || isFixed || !value) return;
    telemetryStateStore.writeUrlState({ q: TelemetryTimeRangeParser.appendQueryFilter(q, field, value) });
  };

  return (
    <div className="tel-block"
         data-test-id="telemetry-events">
      {error ? <div className="tel-error">{error}</div> : null}
      <div className="tel-card__head">
        <span className="tel-card__meta">
          {initialLoading ? '' : `Showing ${effectiveResult.events.length} of ${effectiveResult.total} events`}
        </span>
        {settings.showLiveTail !== false ? (
          <button type="button"
                  className={`tel-btn${live ? ' tel-btn--live' : ''}`}
                  data-test-id="telemetry-live-toggle"
                  onClick={() => setLive((prev) => !prev)}>
            {live ? 'Live Tail: ON' : 'Live Tail'}
          </button>
        ) : null}
      </div>
      <TelemetryEventsBody initialLoading={initialLoading}
                           effectiveResult={effectiveResult}
                           expandedIndex={expandedIndex}
                           onToggleExpand={setExpandedIndex}
                           onAddFilter={addFilter} />
    </div>
  );
}

export default defineComponentSide<ITelemetryEventsSettings>({
  Component: TelemetryEvents,
  defaultSettings() {
    return { query: '', limit: 150, showLiveTail: true };
  },
});
