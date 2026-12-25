import { describe, expect, it } from 'vitest';
import { TelemetryQueryParser } from '../server/src/query';
import type { ITelemetryEvent } from '../server/src/types';
import {
  buildTraceWaterfall,
  classifyWaterfallLayer,
  extractRecentTraces,
  filterRecentTraces,
  formatWaterfallMs,
  recentTracesMqlQuery,
  traceLogsCommand,
  visibleWaterfallSpans,
} from '../src/telemetry/traceWaterfallModel';

function makeEvent(overrides: Partial<ITelemetryEvent>): ITelemetryEvent {
  return {
    ts: '2026-12-25T10:00:00.120Z',
    projectId: 'site-1',
    traceId: 'trace-ssr-1',
    visitorHash: 'v1',
    kind: 'event',
    level: 'info',
    name: 'request.end',
    stage: 'edge',
    host: 'shop.mosetta.link',
    route: '/pricing',
    pageId: 'pricing',
    path: '/pricing',
    tileBrand: '',
    tileName: '',
    tileVersion: '',
    tileSide: '',
    nodeId: '',
    statusCode: 200,
    durationMs: 120,
    errorFingerprint: '',
    message: '',
    attrs: {},
    ...overrides,
  };
}

describe('traceWaterfallModel', () => {
  it('classifies all trace event layers across edge, ssr, action, sql, runner, and app', () => {
    expect(classifyWaterfallLayer({ name: 'request.end', stage: 'edge' })).toBe('edge');
    expect(classifyWaterfallLayer({ name: 'request.passed', stage: 'gate' })).toBe('edge');
    expect(classifyWaterfallLayer({ name: 'ssr.render', stage: 'ssr' })).toBe('ssr');
    expect(classifyWaterfallLayer({ name: 'action.call', stage: 'action' })).toBe('action');
    expect(classifyWaterfallLayer({ name: 'action.ok', stage: 'action' })).toBe('action');
    expect(classifyWaterfallLayer({ name: 'runner.phase', stage: 'ssr', phase: 'epoch' })).toBe('runner');
    expect(classifyWaterfallLayer({ name: 'runner.phase', stage: 'ssr', phase: 'render' })).toBe('ssr');
    expect(classifyWaterfallLayer({ name: 'runner.phase', stage: 'action', phase: 'render' })).toBe('action');
    expect(classifyWaterfallLayer({ name: 'action.phase', stage: 'action', phase: 'catalog.read' })).toBe('app');
    expect(classifyWaterfallLayer({ name: 'action.phase', stage: 'action', phase: 'sql.products' })).toBe('sql');
    expect(classifyWaterfallLayer({ name: 'workbench.action.phase', stage: 'action', phase: 'admission.identity' })).toBe('edge');
    expect(classifyWaterfallLayer({ name: 'workbench.action.phase', stage: 'action', phase: 'read.sql.pages' })).toBe('sql');
    expect(classifyWaterfallLayer({ name: 'workbench.action.phase', stage: 'action', phase: 'editor.read' })).toBe('action');
    expect(classifyWaterfallLayer({ name: 'workbench.action.phase', stage: 'action', phase: 'runner.epoch' })).toBe('runner');
  });

  it('builds a nested SSR waterfall tree with exact offsetMs, critical path, ticks and safe attrs', () => {
    const events: ITelemetryEvent[] = [
      makeEvent({ name: 'request.start', stage: 'edge', durationMs: 0, ts: '2026-12-25T10:00:00.000Z' }),
      makeEvent({ name: 'request.passed', stage: 'gate', durationMs: 4, attrs: { offsetMs: 0 }, ts: '2026-12-25T10:00:00.004Z' }),
      makeEvent({ name: 'runner.phase', stage: 'ssr', durationMs: 3, attrs: { phase: 'epoch', offsetMs: 5 } }),
      makeEvent({ name: 'runner.phase', stage: 'ssr', durationMs: 6, attrs: { phase: 'generation', offsetMs: 5 } }),
      makeEvent({ name: 'runner.phase', stage: 'ssr', durationMs: 14, attrs: { phase: 'route', offsetMs: 11 } }),
      makeEvent({ name: 'runner.phase', stage: 'ssr', durationMs: 3, attrs: { phase: 'catalog', offsetMs: 11 } }),
      makeEvent({ name: 'runner.phase', stage: 'ssr', durationMs: 5, attrs: { phase: 'compose', offsetMs: 14 } }),
      makeEvent({ name: 'runner.phase', stage: 'ssr', durationMs: 80, attrs: { phase: 'render', offsetMs: 30 } }),
      makeEvent({ name: 'ssr.render', stage: 'ssr', durationMs: 112, attrs: { offsetMs: 0 } }),
      makeEvent({ name: 'request.end', stage: 'edge', durationMs: 120 }),
      makeEvent({ traceId: 'other-trace', name: 'request.end', stage: 'edge', durationMs: 999 }),
    ];

    const wf = buildTraceWaterfall('trace-ssr-1', events);
    expect(wf.totalDurationMs).toBe(120);
    expect(wf.errorCount).toBe(0);
    expect(wf.hasEstimatedOffsets).toBe(false);
    expect(wf.ticks.map((t) => t.percent)).toEqual([0, 25, 50, 75, 100]);

    const byLabel = new Map(wf.spans.map((s) => [s.label, s]));
    expect(byLabel.get('Request')?.depth).toBe(0);
    expect(byLabel.get('request.passed')?.depth).toBe(1);
    expect(byLabel.get('ssr.render')?.depth).toBe(1);
    expect(byLabel.get('runner.epoch')?.depth).toBe(2);
    expect(byLabel.get('runner.route')?.depth).toBe(2);
    expect(byLabel.get('runner.catalog')?.depth).toBe(3);
    expect(byLabel.get('runner.compose')?.depth).toBe(3);
    expect(byLabel.get('runner.render')?.depth).toBe(2);
    expect(byLabel.get('runner.render')?.offsetMs).toBe(30);
    expect(byLabel.get('runner.render')?.isCritical).toBe(true);
    expect(byLabel.get('ssr.render')?.isCritical).toBe(true);
    expect(byLabel.get('Request')?.isCritical).toBe(true);

    // Collapsing ssr.render hides its descendants including depth-3 runner.catalog.
    const ssrId = byLabel.get('ssr.render')!.id;
    const collapsed = visibleWaterfallSpans(wf.spans, { collapsedIds: new Set([ssrId]) });
    expect(collapsed.map((s) => s.label)).toEqual(['Request', 'ssr.render', 'request.passed']);

    // Layer filtering isolates runner spans.
    const runnerOnly = visibleWaterfallSpans(wf.spans, { collapsedIds: new Set(), activeLayer: 'runner' });
    expect(runnerOnly.every((s) => s.layer === 'runner')).toBe(true);
    expect(runnerOnly.length).toBe(5);
  });

  it('nests ServerAction call -> action.ok/error -> app.phase and strips unsafe attributes', () => {
    const events: ITelemetryEvent[] = [
      makeEvent({ traceId: 'trace-sa-1', name: 'request.end', stage: 'edge', durationMs: 70, statusCode: 500, level: 'error' }),
      makeEvent({ traceId: 'trace-sa-1', name: 'action.call', stage: 'action', durationMs: 65, statusCode: 500, level: 'error', attrs: { offsetMs: 0, actionPath: '/api/server-action/@demo/shop@1.0.0/orders/server/buy' } }),
      makeEvent({
        traceId: 'trace-sa-1',
        name: 'action.error',
        stage: 'action',
        kind: 'error',
        level: 'error',
        statusCode: 500,
        durationMs: 42,
        tileBrand: '@demo/shop',
        tileName: 'orders',
        tileVersion: '1.0.0',
        message: 'Error: inventory empty',
        attrs: { offsetMs: 18, actionName: 'buy', errorCode: 'OUT_OF_STOCK', sql: 'SELECT secret', stack: 'raw stack' },
      }),
      makeEvent({ traceId: 'trace-sa-1', name: 'action.phase', stage: 'action', durationMs: 15, attrs: { phase: 'catalog.read', offsetMs: 22, secretToken: 'leaked' } }),
    ];

    const wf = buildTraceWaterfall('trace-sa-1', events);
    const byLabel = new Map(wf.spans.map((s) => [s.label, s]));
    expect(byLabel.get('action.call')?.depth).toBe(1);
    expect(byLabel.get('action.error')?.depth).toBe(2);
    expect(byLabel.get('app.catalog.read')?.depth).toBe(3);
    expect(byLabel.get('app.catalog.read')?.offsetMs).toBe(22);
    expect(byLabel.get('action.error')?.errorCode).toBe('OUT_OF_STOCK');
    expect(byLabel.get('action.error')?.errorMessage).toBe('Error: inventory empty');
    expect(byLabel.get('action.error')?.tile).toBe('@demo/shop@1.0.0/orders');
    expect(wf.errorCount).toBe(3);

    const allSafeKeys = wf.spans.flatMap((s) => s.safeAttrs.map((a) => a.key));
    expect(allSafeKeys).not.toContain('sql');
    expect(allSafeKeys).not.toContain('stack');
    expect(allSafeKeys).not.toContain('secretToken');
  });

  it('estimates fallback offsetMs from event timestamps when attrs.offsetMs is absent on historical traces', () => {
    const events: ITelemetryEvent[] = [
      makeEvent({ traceId: 'trace-old', name: 'request.start', stage: 'edge', durationMs: 0, ts: '2026-12-25T10:00:00.000Z' }),
      makeEvent({ traceId: 'trace-old', name: 'ssr.render', stage: 'ssr', durationMs: 90, ts: '2026-12-25T10:00:00.095Z', attrs: {} }),
      makeEvent({ traceId: 'trace-old', name: 'runner.phase', stage: 'ssr', durationMs: 60, ts: '2026-12-25T10:00:00.100Z', attrs: { phase: 'render' } }),
      makeEvent({ traceId: 'trace-old', name: 'request.end', stage: 'edge', durationMs: 100, ts: '2026-12-25T10:00:00.100Z' }),
    ];

    const wf = buildTraceWaterfall('trace-old', events);
    expect(wf.hasEstimatedOffsets).toBe(true);
    const ssr = wf.spans.find((s) => s.label === 'ssr.render')!;
    const render = wf.spans.find((s) => s.label === 'runner.render')!;
    expect(ssr.offsetSource).toBe('estimated');
    expect(ssr.offsetMs).toBe(5);
    expect(render.offsetSource).toBe('estimated');
    expect(render.offsetMs).toBe(40);
  });

  it('generates valid MQL for recent slow traces and filters/deduplicates traces accurately', () => {
    for (const w of ['1h', '24h', '7d', '14d']) {
      const q = recentTracesMqlQuery(w);
      expect(TelemetryQueryParser.parse(q).ok).toBe(true);
    }

    const traces = extractRecentTraces([
      makeEvent({ traceId: 't-fast', name: 'request.end', route: '/', durationMs: 45, ts: '2026-12-25T10:01:00.000Z' }),
      makeEvent({ traceId: 't-slow-ssr', name: 'request.end', route: '/pricing', durationMs: 480, ts: '2026-12-25T10:00:00.000Z' }),
      makeEvent({ traceId: 't-slow-action', name: 'action.call', stage: 'action', path: '/api/server-action/@a/b@1/c/server/pay', route: '', durationMs: 620, statusCode: 500, level: 'error', ts: '2026-12-25T10:02:00.000Z' }),
      makeEvent({ traceId: 't-slow-action', name: 'request.end', stage: 'edge', path: '/api/server-action/@a/b@1/c/server/pay', route: '', durationMs: 650, statusCode: 500, level: 'error', ts: '2026-12-25T10:02:00.030Z' }),
      makeEvent({ traceId: 't-wb', name: 'workbench.action.end', stage: 'action', route: '/workbench/pages', durationMs: 210, attrs: { actionName: 'listPages' }, ts: '2026-12-25T10:03:00.000Z' }),
    ]);

    expect(traces).toHaveLength(4);
    const slowest = filterRecentTraces(traces, { kind: 'all', minDurationMs: 100, search: '', sort: 'slowest' });
    expect(slowest.map((t) => t.traceId)).toEqual(['t-slow-action', 't-slow-ssr', 't-wb']);

    const errorsOnly = filterRecentTraces(traces, { kind: 'errors', minDurationMs: 0, search: '', sort: 'slowest' });
    expect(errorsOnly.map((t) => t.traceId)).toEqual(['t-slow-action']);

    const searched = filterRecentTraces(traces, { kind: 'all', minDurationMs: 0, search: 'listPages', sort: 'newest' });
    expect(searched.map((t) => t.traceId)).toEqual(['t-wb']);

    expect(formatWaterfallMs(1250)).toBe('1.25\u00A0s');
    expect(formatWaterfallMs(4.26)).toBe('4.3\u00A0ms');
    expect(traceLogsCommand('abc-123')).toBe('mosetta logs --trace abc-123');
    expect(traceLogsCommand('bad trace; rm -rf')).toBe('');
  });
});
