import type { ITelemetryAlertRule } from '../../server/src/management';
import type { IDatabase } from '@mosetta/server-action/server';

export const DEFAULT_TELEMETRY_ALERT_IDS = ['tile-errors', 'slow-actions'] as const;
export const MAX_ENABLED_TELEMETRY_ALERTS = 12;

export interface IStoredTelemetryAlertRule extends ITelemetryAlertRule {
  readonly revision: number;
}

type TTelemetryAlertRow = Omit<IStoredTelemetryAlertRule, 'enabled'> & { readonly enabled: 0 | 1 };

const ALERT_FIELDS = `id, name, enabled, severity, query, metric, operator, threshold, window,
  target_kind AS targetKind, target_ref AS targetRef, muted_until_ms AS mutedUntilMs, revision`;

function alertFromRow(row: TTelemetryAlertRow): IStoredTelemetryAlertRule {
  return { ...row, enabled: row.enabled === 1 };
}

/** Palette persistence for project-bound telemetry alert rules. */
export class SqlProjectTelemetryAlerts {
  constructor(private readonly db: IDatabase) {}

  async list(projectId: string): Promise<readonly IStoredTelemetryAlertRule[]> {
    const { results } = await this.db.prepare(`SELECT ${ALERT_FIELDS}
      FROM project_telemetry_alerts WHERE project_id = ? ORDER BY name, id`)
      .bind(projectId).all<TTelemetryAlertRow>();
    return results.map(alertFromRow);
  }

  async get(projectId: string, id: string): Promise<IStoredTelemetryAlertRule | null> {
    const row = await this.db.prepare(`SELECT ${ALERT_FIELDS}
      FROM project_telemetry_alerts WHERE project_id = ? AND id = ?`)
      .bind(projectId, id).first<TTelemetryAlertRow>();
    return row && alertFromRow(row);
  }

  async put(projectId: string, rule: ITelemetryAlertRule, expectedRevision: number): Promise<IStoredTelemetryAlertRule | null> {
    // Default rules count until overridden. The same statement enforces the limit and the revision.
    const [errorsId, actionsId] = DEFAULT_TELEMETRY_ALERT_IDS;
    const row = await this.db.prepare(`WITH supplied (
      project_id, id, name, enabled, severity, query, metric, operator, threshold,
      window, target_kind, target_ref, muted_until_ms, revision, errors_id, actions_id, rule_limit
    ) AS (VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)),
    other_rules AS (
      SELECT r.id, r.enabled FROM project_telemetry_alerts AS r, supplied AS s
      WHERE r.project_id = s.project_id AND r.id <> s.id
    )
    INSERT INTO project_telemetry_alerts (
      project_id, id, name, enabled, severity, query, metric, operator, threshold,
      window, target_kind, target_ref, muted_until_ms, revision
    )
    SELECT project_id, id, name, enabled, severity, query, metric, operator, threshold,
      window, target_kind, target_ref, muted_until_ms, revision + 1
    FROM supplied AS s
    WHERE COALESCE((SELECT r.revision FROM project_telemetry_alerts AS r
      WHERE r.project_id = s.project_id AND r.id = s.id), 0) = s.revision
      AND (s.enabled = 0 OR (
        SELECT COALESCE(SUM(enabled), 0) + (s.id <> s.errors_id) + (s.id <> s.actions_id)
          - COUNT(CASE WHEN id IN (s.errors_id, s.actions_id) THEN 1 END) FROM other_rules
      ) < s.rule_limit)
    ON CONFLICT (project_id, id) DO UPDATE SET
      name = excluded.name, enabled = excluded.enabled, severity = excluded.severity,
      query = excluded.query, metric = excluded.metric, operator = excluded.operator,
      threshold = excluded.threshold, window = excluded.window, target_kind = excluded.target_kind,
      target_ref = excluded.target_ref, muted_until_ms = excluded.muted_until_ms, revision = excluded.revision
    RETURNING ${ALERT_FIELDS}`)
      .bind(projectId, rule.id, rule.name, Number(rule.enabled), rule.severity, rule.query, rule.metric,
        rule.operator, rule.threshold, rule.window, rule.targetKind, rule.targetRef, rule.mutedUntilMs,
        expectedRevision, errorsId, actionsId, MAX_ENABLED_TELEMETRY_ALERTS)
      .first<TTelemetryAlertRow>();
    return row && alertFromRow(row);
  }

  async remove(projectId: string, id: string): Promise<boolean> {
    const result = await this.db.prepare('DELETE FROM project_telemetry_alerts WHERE project_id = ? AND id = ?').bind(projectId, id).run();
    return Boolean(result.meta.changes);
  }
}
