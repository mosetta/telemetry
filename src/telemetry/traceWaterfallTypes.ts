import type { ITelemetryEvent, TTelemetryLevel, TTelemetryStage } from '../../server/src/types';

export type TWaterfallLayer = 'edge' | 'ssr' | 'action' | 'sql' | 'runner' | 'app';
export type TWaterfallOffsetSource = 'exact' | 'estimated' | 'missing';
export type TRecentTraceKind = 'ssr' | 'action' | 'workbench';
export type TRecentTracesFilterKind = 'all' | TRecentTraceKind | 'errors';
export type TRecentTracesSort = 'slowest' | 'newest';

export interface IWaterfallLayerMeta {
  readonly layer: TWaterfallLayer;
  readonly label: string;
  readonly shortLabel: string;
}

export const WATERFALL_LAYERS: readonly IWaterfallLayerMeta[] = [
  { layer: 'edge', label: 'Edge / Gate', shortLabel: 'Edge' },
  { layer: 'ssr', label: 'SSR', shortLabel: 'SSR' },
  { layer: 'action', label: 'ServerAction', shortLabel: 'Action' },
  { layer: 'sql', label: 'SQL / Store', shortLabel: 'SQL' },
  { layer: 'runner', label: 'Isolate / Runner', shortLabel: 'Runner' },
  { layer: 'app', label: 'App / Custom', shortLabel: 'App' },
];

export interface IWaterfallSafeAttr {
  readonly key: string;
  readonly value: string;
}

export interface IWaterfallSpan {
  readonly id: string;
  readonly parentId: string | null;
  readonly depth: number;
  readonly label: string;
  readonly eventName: string;
  readonly stage: TTelemetryStage;
  readonly layer: TWaterfallLayer;
  readonly durationMs: number;
  readonly offsetMs?: number;
  readonly offsetSource: TWaterfallOffsetSource;
  readonly statusCode: number;
  readonly level: TTelemetryLevel;
  readonly isError: boolean;
  readonly isCritical: boolean;
  readonly childrenCount: number;
  readonly ts: string;
  readonly route: string;
  readonly path: string;
  readonly tile: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly safeAttrs: readonly IWaterfallSafeAttr[];
}

export interface IWaterfallTick {
  readonly offsetMs: number;
  readonly percent: number;
  readonly label: string;
}

export interface ITraceWaterfall {
  readonly traceId: string;
  readonly spans: readonly IWaterfallSpan[];
  readonly totalDurationMs: number;
  readonly ticks: readonly IWaterfallTick[];
  readonly criticalDurationMs: number;
  readonly errorCount: number;
  readonly layerCounts: Readonly<Record<TWaterfallLayer, number>>;
  readonly hasEstimatedOffsets: boolean;
}

export interface IRecentTraceSummary {
  readonly traceId: string;
  readonly kind: TRecentTraceKind;
  readonly label: string;
  readonly route: string;
  readonly actionName: string;
  readonly durationMs: number;
  readonly statusCode: number;
  readonly isError: boolean;
  readonly ts: string;
  readonly eventName: string;
  readonly stage: TTelemetryStage;
}

export interface IRecentTracesFilter {
  readonly kind: TRecentTracesFilterKind;
  readonly minDurationMs: number;
  readonly search: string;
  readonly sort: TRecentTracesSort;
}

export const SAFE_WORD_RE = /^[a-zA-Z0-9_./:@-]{1,120}$/;

export function validTraceId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,64}$/.test(value);
}

export function isNonNegativeMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function roundWaterfallMs(value: number): number {
  return Math.max(0, Math.round(value * 100) / 100);
}

export function formatWaterfallMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}\u00A0s`;
  const rounded = ms < 10 ? Math.round(ms * 10) / 10 : Math.round(ms);
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(rounded)}\u00A0ms`;
}

export function traceLogsCommand(traceId: string): string {
  return validTraceId(traceId) ? `mosetta logs --trace ${traceId}` : '';
}

export function recentTracesMqlQuery(window: string): string {
  const safeWindow = /^(?:15m|1h|6h|24h|7d|14d)$/.test(window) ? window : '24h';
  return `last=${safeWindow} (event=request.end or event=workbench.action.end or event=action.call) has:traceId | limit 100`;
}

function traceKindOf(ev: ITelemetryEvent): TRecentTraceKind {
  if (ev.name === 'workbench.action.end') return 'workbench';
  if (ev.name === 'action.call' || ev.stage === 'action' || ev.path.startsWith('/api/server-action/')) return 'action';
  return 'ssr';
}

function tracePriorityOf(ev: ITelemetryEvent): number {
  if (ev.name === 'request.end') return 3;
  if (ev.name === 'workbench.action.end') return 2;
  return 1;
}

export function extractRecentTraces(events: readonly ITelemetryEvent[]): readonly IRecentTraceSummary[] {
  const bestById = new Map<string, { readonly priority: number; readonly ev: ITelemetryEvent }>();
  for (const ev of events) {
    if (!validTraceId(ev.traceId) || !isNonNegativeMs(ev.durationMs)) continue;
    const priority = tracePriorityOf(ev);
    const prev = bestById.get(ev.traceId);
    if (!prev || priority > prev.priority || (priority === prev.priority && ev.durationMs > prev.ev.durationMs)) {
      bestById.set(ev.traceId, { priority, ev });
    }
  }
  return [...bestById.values()].map(({ ev }) => {
    const kind = traceKindOf(ev);
    const actionName = typeof ev.attrs?.actionName === 'string' && SAFE_WORD_RE.test(ev.attrs.actionName)
      ? ev.attrs.actionName
      : '';
    const route = ev.route || ev.path || '/';
    const label = actionName ? `${actionName} (${route})` : route;
    const isError = ev.statusCode >= 400 || ev.level === 'error' || ev.kind === 'error';
    return {
      traceId: ev.traceId,
      kind,
      label,
      route,
      actionName,
      durationMs: ev.durationMs,
      statusCode: ev.statusCode,
      isError,
      ts: ev.ts,
      eventName: ev.name,
      stage: ev.stage,
    };
  });
}

export function filterRecentTraces(
  traces: readonly IRecentTraceSummary[],
  filter: IRecentTracesFilter,
): readonly IRecentTraceSummary[] {
  const needle = filter.search.trim().toLowerCase();
  const filtered = traces.filter((item) => {
    if (filter.kind === 'errors' && !item.isError) return false;
    if (filter.kind !== 'all' && filter.kind !== 'errors' && item.kind !== filter.kind) return false;
    if (item.durationMs < filter.minDurationMs) return false;
    if (!needle) return true;
    return item.label.toLowerCase().includes(needle)
      || item.route.toLowerCase().includes(needle)
      || item.actionName.toLowerCase().includes(needle)
      || item.traceId.toLowerCase().includes(needle);
  });
  return filtered.sort((a, b) => (
    filter.sort === 'newest'
      ? b.ts.localeCompare(a.ts) || b.durationMs - a.durationMs
      : b.durationMs - a.durationMs || b.ts.localeCompare(a.ts)
  ));
}
