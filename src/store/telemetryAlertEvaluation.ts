import { telemetryAlertMatches, telemetryAlertQuery, telemetryAlertTargetFilters } from '../../server/src/management';
import type { IActiveTelemetryAlert, ITelemetryAlertRule } from '../../server/src/management';
import { TelemetryTimeRangeParser } from '../../server/src/query';
import type { ITelemetryMqlBatchItem, ITelemetryMqlBatchResult } from '../../server/src/query';
import type { SqlProjectTelemetryAlerts } from './sqlTelemetryAlerts';
import { DEFAULT_TELEMETRY_ALERTS, publicTelemetryAlert } from './telemetryAlertRules';

export type TQueryBatch = (queries: readonly ITelemetryMqlBatchItem[]) => Promise<ITelemetryMqlBatchResult>;

export async function listTelemetryAlertRules(projectId: string, store: Pick<SqlProjectTelemetryAlerts, 'list'>): Promise<readonly ITelemetryAlertRule[]> {
  const saved = await store.list(projectId);
  const known = new Set(saved.map((rule) => rule.id));
  return [...DEFAULT_TELEMETRY_ALERTS.filter(({ id }) => !known.has(id)), ...saved].map(publicTelemetryAlert);
}

function numeric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function comparedMetric(map: unknown, key: string): number | null {
  return map && typeof map === 'object' && Object.hasOwn(map, key)
    ? numeric((map as Readonly<Record<string, unknown>>)[key])
    : null;
}

function dimensionsFrom(row: Readonly<Record<string, unknown>>, rule: ITelemetryAlertRule): Record<string, string> {
  const values = {
    route: row.route, pageId: row.page, tileBrand: row.brand, tileName: row.tile, tileVersion: row.version, nodeId: row.node,
    ...telemetryAlertTargetFilters(rule),
  };
  return Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && Boolean(entry[1])));
}

function matchedRows(rule: ITelemetryAlertRule, rows: readonly Readonly<Record<string, unknown>>[]): readonly IActiveTelemetryAlert[] {
  return rows.flatMap((row) => {
    const value = numeric(row[rule.metric]);
    const delta = comparedMetric(row.delta, rule.metric);
    const deltaPct = comparedMetric(row.deltaPct, rule.metric);
    if (value === null || !telemetryAlertMatches(rule, value, deltaPct)) return [];

    const dimensions = dimensionsFrom(row, rule);
    const query = telemetryAlertQuery(rule, dimensions);
    const params = new URLSearchParams({ view: 'explorer', q: query, window: rule.window });
    return [{
      id: JSON.stringify([rule.id, dimensions, row._bucket ?? null]), rule, value, delta, deltaPct,
      ...dimensions, query, href: `/workbench/telemetry?${params}`,
    }];
  });
}

function alertQueries(rules: readonly ITelemetryAlertRule[], now: number): readonly ITelemetryMqlBatchItem[] {
  const to = new Date(now).toISOString();
  return rules.map((rule) => {
    const range = TelemetryTimeRangeParser.parseLastRange(rule.window, 0);
    const from = range.kind === 'relative' ? new Date(now - range.durationMs).toISOString() : undefined;
    return { id: rule.id, q: telemetryAlertQuery(rule), from, to };
  });
}

function collectActiveAlerts(rules: readonly ITelemetryAlertRule[], result: ITelemetryMqlBatchResult): readonly IActiveTelemetryAlert[] {
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  return result.results.flatMap((item) => {
    const rule = byId.get(item.id);
    if (!rule || !('dataset' in item)) return [];
    const dataset = item.dataset;
    if (dataset.kind === 'events' || dataset.kind === 'funnel') return [];
    return matchedRows(rule, dataset.rows);
  });
}

/** Evaluate the bounded rules in a single request, respecting edits made on any host. */
export async function activeAlerts(
  configured: readonly ITelemetryAlertRule[],
  batch: TQueryBatch,
  now = Date.now(),
): Promise<readonly IActiveTelemetryAlert[]> {
  const rules = configured.filter((rule) => rule.enabled && Number(rule.mutedUntilMs) <= now);
  if (!rules.length) return [];
  return collectActiveAlerts(rules, await batch(alertQueries(rules, now)));
}
