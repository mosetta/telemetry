import type { ITelemetryEvent, TTelemetryStage } from '../../server/src/types';
import {
  formatWaterfallMs,
  isNonNegativeMs,
  roundWaterfallMs,
  SAFE_WORD_RE,
  type ITraceWaterfall,
  type IWaterfallSafeAttr,
  type IWaterfallSpan,
  type IWaterfallTick,
  type TWaterfallLayer,
  type TWaterfallOffsetSource,
} from './traceWaterfallTypes';

export {
  extractRecentTraces,
  filterRecentTraces,
  formatWaterfallMs,
  recentTracesMqlQuery,
  traceLogsCommand,
  validTraceId,
  WATERFALL_LAYERS,
  type IRecentTracesFilter,
  type IRecentTraceSummary,
  type ITraceWaterfall,
  type IWaterfallLayerMeta,
  type IWaterfallSafeAttr,
  type IWaterfallSpan,
  type IWaterfallTick,
  type TRecentTraceKind,
  type TRecentTracesFilterKind,
  type TRecentTracesSort,
  type TWaterfallLayer,
  type TWaterfallOffsetSource,
} from './traceWaterfallTypes';

const VALID_PHASE_RE = /^[a-zA-Z][a-zA-Z0-9_.-]{0,95}$/;
const CHECKPOINT_NAMES = new Set(['ssr.render', 'ssr.degraded', 'ssr.error', 'action.call', 'action.ok', 'action.error']);
const GATE_STEP_NAMES = new Set(['request.passed', 'request.blocked', 'request.rate_limited', 'route.matched']);
const SAFE_INSPECTOR_KEYS = new Set([
  'phase', 'actionName', 'actionPath', 'reason', 'connection', 'method', 'cache',
  'indexChecks', 'groupedChecks', 'notModified', 'offsetMs', 'errorCode', 'errorName',
]);

interface IRawSpan {
  readonly id: string;
  readonly label: string;
  readonly phase?: string;
  readonly event: ITelemetryEvent;
  readonly layer: TWaterfallLayer;
  readonly durationMs: number;
  readonly offsetMs?: number;
  readonly offsetSource: TWaterfallOffsetSource;
  readonly isRoot: boolean;
  readonly isError: boolean;
}

export function classifyWaterfallLayer(input: {
  readonly name: string;
  readonly stage: TTelemetryStage;
  readonly phase?: string;
}): TWaterfallLayer {
  const { name, stage, phase = '' } = input;
  if (name === 'request.end' || name === 'request.start' || GATE_STEP_NAMES.has(name)) return 'edge';
  if (name === 'workbench.page.end' || name === 'ssr.render' || name === 'ssr.degraded' || name === 'ssr.error') return 'ssr';
  if (name === 'workbench.action.end' || name === 'action.call' || name === 'action.ok' || name === 'action.error') return 'action';
  if (name === 'worker.admission') return 'runner';
  if (name === 'runner.phase') return phase === 'render' ? (stage === 'ssr' ? 'ssr' : 'action') : 'runner';
  if (name === 'action.phase') return phase.includes('sql') ? 'sql' : 'app';
  if (name === 'workbench.action.phase') {
    if (phase.startsWith('admission.') || phase.endsWith('.admission')) return 'edge';
    if (phase.includes('.sql.') || phase.endsWith('.permissions')) return 'sql';
    if (phase.startsWith('runner.')) return phase === 'runner.render' ? 'action' : 'runner';
    if (phase.startsWith('editor.')) return 'action';
  }
  return stage === 'ssr' ? 'ssr' : stage === 'action' ? 'action' : stage === 'edge' || stage === 'gate' || stage === 'route' ? 'edge' : 'app';
}

function formatTileRef(event: ITelemetryEvent): string {
  const brand = event.tileBrand?.trim() ?? '';
  const name = event.tileName?.trim() ?? '';
  const version = event.tileVersion?.trim() ?? '';
  if (!brand && !name) return '';
  return `${brand}${version ? `@${version}` : ''}${name ? `/${name}` : ''}`;
}

function extractSafeAttrs(attrs: Readonly<Record<string, unknown>> | undefined): readonly IWaterfallSafeAttr[] {
  if (!attrs) return [];
  const out: IWaterfallSafeAttr[] = [];
  for (const [key, value] of Object.entries(attrs)) {
    if (!SAFE_INSPECTOR_KEYS.has(key) || value === undefined || value === null || value === '') continue;
    if (typeof value === 'number' && Number.isFinite(value)) {
      out.push({ key, value: key === 'offsetMs' ? `+${formatWaterfallMs(value)}` : String(value) });
    } else if (typeof value === 'boolean') {
      out.push({ key, value: String(value) });
    } else if (typeof value === 'string' && SAFE_WORD_RE.test(value)) {
      out.push({ key, value });
    }
  }
  return out;
}

function resolveTraceOriginMs(events: readonly ITelemetryEvent[]): { readonly originMs: number | null; readonly hasTimeSpread: boolean } {
  const timestamps = new Set<number>();
  let rootOrigin: number | null = null;
  let minStart: number | null = null;
  for (const ev of events) {
    const ms = Date.parse(ev.ts);
    if (!Number.isFinite(ms)) continue;
    timestamps.add(ms);
    if (ev.name === 'request.start' || ev.name === 'workbench.action.start') {
      rootOrigin = rootOrigin === null ? ms : Math.min(rootOrigin, ms);
    }
    if ((ev.name === 'request.end' || ev.name === 'workbench.action.end' || ev.name === 'workbench.page.end') && isNonNegativeMs(ev.durationMs)) {
      const start = ms - ev.durationMs;
      rootOrigin = rootOrigin === null ? start : Math.min(rootOrigin, start);
    }
    const start = isNonNegativeMs(ev.durationMs) ? ms - ev.durationMs : ms;
    minStart = minStart === null ? start : Math.min(minStart, start);
  }
  return { originMs: rootOrigin ?? minStart, hasTimeSpread: timestamps.size > 1 };
}

function parseRawSpan(
  event: ITelemetryEvent,
  index: number,
  timingCtx: { readonly originMs: number | null; readonly hasTimeSpread: boolean },
): IRawSpan | null {
  const { name, stage, attrs, durationMs } = event;
  if (!isNonNegativeMs(durationMs)) return null;
  let label: string | null = null;
  let phase: string | undefined;
  let isRoot = false;
  let explicitOffset: number | undefined;

  if (name === 'workbench.action.end' && stage === 'action') {
    label = 'Workbench action';
    isRoot = true;
    explicitOffset = 0;
  } else if (name === 'request.end' && stage === 'edge') {
    label = 'Request';
    isRoot = true;
    explicitOffset = 0;
  } else if (name === 'workbench.page.end' && stage === 'ssr') {
    label = 'Workbench page';
    isRoot = true;
    explicitOffset = 0;
  } else if (GATE_STEP_NAMES.has(name)) {
    label = name;
    if (isNonNegativeMs(attrs?.offsetMs)) explicitOffset = attrs.offsetMs;
  } else if (name === 'worker.admission' && (stage === 'action' || stage === 'ssr')) {
    const reason = typeof attrs?.reason === 'string' && VALID_PHASE_RE.test(attrs.reason) ? attrs.reason : '';
    label = reason ? `worker.admission (${reason})` : 'worker.admission';
    if (isNonNegativeMs(attrs?.offsetMs)) explicitOffset = attrs.offsetMs;
  } else if ((stage === 'action' || stage === 'ssr') && CHECKPOINT_NAMES.has(name)) {
    label = name;
    if (isNonNegativeMs(attrs?.offsetMs)) explicitOffset = attrs.offsetMs;
  } else if ((stage === 'action' || stage === 'ssr') && (name === 'runner.phase' || name === 'action.phase' || name === 'workbench.action.phase')) {
    const rawPhase = attrs?.phase;
    if (typeof rawPhase !== 'string' || !VALID_PHASE_RE.test(rawPhase)) return null;
    phase = rawPhase;
    if (name === 'action.phase' && stage === 'action') label = `app.${rawPhase}`;
    else if (name === 'runner.phase') label = `runner.${rawPhase}`;
    else if (name === 'workbench.action.phase' && stage === 'action') label = rawPhase;
    else return null;
    if (isNonNegativeMs(attrs?.offsetMs)) explicitOffset = attrs.offsetMs;
  } else {
    return null;
  }

  let offsetMs = explicitOffset;
  let offsetSource: TWaterfallOffsetSource = explicitOffset !== undefined ? 'exact' : 'missing';
  if (offsetMs === undefined && timingCtx.originMs !== null && timingCtx.hasTimeSpread) {
    const endMs = Date.parse(event.ts);
    if (Number.isFinite(endMs)) {
      offsetMs = roundWaterfallMs(Math.max(0, endMs - timingCtx.originMs - durationMs));
      offsetSource = 'estimated';
    }
  }
  const isError = name.endsWith('.error') || name === 'request.blocked' || name === 'request.rate_limited'
    || event.statusCode >= 400 || event.kind === 'error';
  return { id: `span-${index}`, label, phase, event, layer: classifyWaterfallLayer({ name, stage, phase }), durationMs, offsetMs, offsetSource, isRoot, isError };
}

function assignParents(rawSpans: readonly IRawSpan[]): ReadonlyMap<string, string | null> {
  const root = rawSpans.find((s) => s.isRoot);
  const ssr = rawSpans.find((s) => s.event.name === 'ssr.render' || s.event.name === 'ssr.degraded' || s.event.name === 'ssr.error');
  const actionCall = rawSpans.find((s) => s.event.name === 'action.call');
  const actionExec = rawSpans.find((s) => s.event.name === 'action.ok' || s.event.name === 'action.error');
  const runnerRoute = rawSpans.find((s) => s.event.name === 'runner.phase' && s.phase === 'route');
  const bindAdmission = rawSpans.find((s) => s.event.name === 'workbench.action.phase' && s.phase === 'bind.admission');
  const readAdmission = rawSpans.find((s) => s.event.name === 'workbench.action.phase' && s.phase === 'read.admission');
  const editorRead = rawSpans.find((s) => s.event.name === 'workbench.action.phase' && s.phase === 'editor.read');

  const parents = new Map<string, string | null>();
  for (const span of rawSpans) {
    if (span.id === root?.id) {
      parents.set(span.id, null);
      continue;
    }
    const { name, stage } = span.event;
    const phase = span.phase ?? '';
    let parent: string | null = root?.id ?? null;
    if (name === 'action.ok' || name === 'action.error') parent = actionCall?.id ?? root?.id ?? null;
    else if (name === 'action.phase') parent = actionExec?.id ?? actionCall?.id ?? root?.id ?? null;
    else if (name === 'runner.phase') {
      parent = stage === 'ssr' && (phase === 'catalog' || phase === 'compose') && runnerRoute && runnerRoute.id !== span.id
        ? runnerRoute.id
        : (stage === 'ssr' ? ssr?.id : actionCall?.id) ?? root?.id ?? null;
    } else if (name === 'worker.admission') parent = (stage === 'ssr' ? ssr?.id : actionCall?.id) ?? root?.id ?? null;
    else if (name === 'workbench.action.phase') {
      if ((phase.startsWith('bind.sql.') || phase === 'bind.permissions') && bindAdmission) parent = bindAdmission.id;
      else if ((phase.startsWith('read.sql.') || phase === 'read.permissions') && (editorRead || readAdmission)) {
        parent = editorRead?.id ?? readAdmission?.id ?? root?.id ?? null;
      }
    }
    parents.set(span.id, parent === span.id ? null : parent);
  }
  return parents;
}

function computeCriticalIds(
  childrenMap: ReadonlyMap<string | null, readonly IRawSpan[]>,
  roots: readonly IRawSpan[],
): ReadonlySet<string> {
  const critical = new Set<string>();
  function pickHeaviest(nodes: readonly IRawSpan[]): IRawSpan | null {
    let best: IRawSpan | null = null;
    for (const node of nodes) {
      if (node.offsetMs === undefined) continue;
      if (!best || node.durationMs > best.durationMs) best = node;
    }
    return best;
  }
  function walk(node: IRawSpan | null): void {
    if (!node) return;
    critical.add(node.id);
    const kids = (childrenMap.get(node.id) ?? []).filter((k) => k.offsetMs !== undefined);
    walk(pickHeaviest(kids));
  }
  walk(pickHeaviest(roots) ?? roots[0] ?? null);
  return critical;
}

function buildTicks(totalDurationMs: number): readonly IWaterfallTick[] {
  return [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const offsetMs = roundWaterfallMs(totalDurationMs * ratio);
    return { offsetMs, percent: Math.round(ratio * 100), label: formatWaterfallMs(offsetMs) };
  });
}

export function buildTraceWaterfall(traceId: string, events: readonly ITelemetryEvent[]): ITraceWaterfall {
  const matched = events.filter((ev) => ev.traceId === traceId);
  const timingCtx = resolveTraceOriginMs(matched);
  const rawSpans = matched.map((ev, index) => parseRawSpan(ev, index, timingCtx)).filter((s): s is IRawSpan => s !== null);
  const parents = assignParents(rawSpans);

  const childrenMap = new Map<string | null, IRawSpan[]>();
  for (const span of rawSpans) {
    const parentId = parents.get(span.id) ?? null;
    const list = childrenMap.get(parentId) ?? [];
    list.push(span);
    childrenMap.set(parentId, list);
  }
  for (const list of childrenMap.values()) {
    list.sort((a, b) => (a.offsetMs ?? Infinity) - (b.offsetMs ?? Infinity) || b.durationMs - a.durationMs || a.label.localeCompare(b.label));
  }

  const roots = childrenMap.get(null) ?? [];
  const criticalIds = computeCriticalIds(childrenMap, roots);
  const ordered: IWaterfallSpan[] = [];
  const layerCounts: Record<TWaterfallLayer, number> = { edge: 0, ssr: 0, action: 0, sql: 0, runner: 0, app: 0 };
  let totalDurationMs = 1;
  let errorCount = 0;
  let hasEstimatedOffsets = false;

  function visit(nodes: readonly IRawSpan[], depth: number): void {
    for (const raw of nodes) {
      const kids = childrenMap.get(raw.id) ?? [];
      layerCounts[raw.layer] += 1;
      if (raw.isError) errorCount += 1;
      if (raw.offsetSource === 'estimated') hasEstimatedOffsets = true;
      totalDurationMs = Math.max(totalDurationMs, (raw.offsetMs ?? 0) + raw.durationMs);
      const errorCode = typeof raw.event.attrs?.errorCode === 'string' && SAFE_WORD_RE.test(raw.event.attrs.errorCode)
        ? raw.event.attrs.errorCode : undefined;
      const showErrorMessage = raw.event.name.endsWith('.error') || raw.event.statusCode >= 400;
      ordered.push({
        id: raw.id, parentId: parents.get(raw.id) ?? null, depth, label: raw.label, eventName: raw.event.name,
        stage: raw.event.stage, layer: raw.layer, durationMs: raw.durationMs, offsetMs: raw.offsetMs,
        offsetSource: raw.offsetSource, statusCode: raw.event.statusCode, level: raw.event.level,
        isError: raw.isError, isCritical: criticalIds.has(raw.id), childrenCount: kids.length,
        ts: raw.event.ts, route: raw.event.route || '', path: raw.event.path || '', tile: formatTileRef(raw.event),
        ...(errorCode ? { errorCode } : {}),
        ...(showErrorMessage && raw.event.message ? { errorMessage: raw.event.message } : {}),
        safeAttrs: extractSafeAttrs(raw.event.attrs),
      });
      if (kids.length > 0) visit(kids, depth + 1);
    }
  }
  visit(roots, 0);

  const criticalDurationMs = ordered.filter((s) => s.isCritical).reduce((max, s) => Math.max(max, s.durationMs), 0);
  return { traceId, spans: ordered, totalDurationMs: roundWaterfallMs(totalDurationMs), ticks: buildTicks(totalDurationMs), criticalDurationMs: roundWaterfallMs(criticalDurationMs), errorCount, layerCounts, hasEstimatedOffsets };
}

export function visibleWaterfallSpans(
  spans: readonly IWaterfallSpan[],
  options: { readonly collapsedIds: ReadonlySet<string>; readonly activeLayer?: TWaterfallLayer | null },
): readonly IWaterfallSpan[] {
  const { collapsedIds, activeLayer = null } = options;
  const byId = new Map(spans.map((s) => [s.id, s]));
  function isHiddenByCollapse(span: IWaterfallSpan): boolean {
    let cursor = span.parentId;
    while (cursor) {
      if (collapsedIds.has(cursor)) return true;
      cursor = byId.get(cursor)?.parentId ?? null;
    }
    return false;
  }
  return spans.filter((span) => !isHiddenByCollapse(span) && (!activeLayer || span.layer === activeLayer));
}
