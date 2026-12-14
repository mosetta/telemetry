import type { ITelemetryDashboardDefinition, ITelemetryDashboardWidget } from '../../server/src/management';
import { QUERY_MAX_BATCH_SIZE, QUERY_MAX_LENGTH, TelemetryQueryError } from '../../server/src/query';
import { CallerFetchError } from '@mosetta/server-action/core';
import type { IDatabase } from '@mosetta/server-action/server';
import type { IActiveTelemetryAlert, ITelemetryAlertRule, ITelemetryDashboard } from '../../server/src/management';
import type { IChangeInput, TSaveDashboard } from '../../tiles/telemetryWorkspace/telemetryCommon';
import { SqlProjectTelemetryAlerts } from './sqlTelemetryAlerts';
import { SqlProjectTelemetryDashboards } from './sqlTelemetryDashboards';
import { activeAlerts, listTelemetryAlertRules, type TQueryBatch } from './telemetryAlertEvaluation';
import { defaultTelemetryAlert, publicTelemetryAlert, readTelemetryAlert } from './telemetryAlertRules';
import { parseSavedMql, telemetryRecord, telemetryText } from './telemetryInput';
import { TELEMETRY_MIGRATIONS } from './migrations';

function readWidget(value: unknown): ITelemetryDashboardWidget {
  const input = telemetryRecord(value);
  const id = telemetryText(input.id, 'widget ID', { max: 64 });
  const { viz, span } = input;
  if (!/^[\w-]+$/.test(id) || (viz !== 'kpi' && viz !== 'timeseries' && viz !== 'table' && viz !== 'funnel')
    || (span !== undefined && span !== 1 && span !== 2)) {
    throw new TelemetryQueryError('Invalid dashboard widget settings', 0);
  }
  const query = telemetryText(input.query, 'widget query', { max: QUERY_MAX_LENGTH, allowEmpty: true });
  parseSavedMql(query);
  return { id, title: telemetryText(input.title, 'widget title', { max: 120 }), viz, query, ...(span ? { span } : {}) };
}

function readDashboard(input: Readonly<Record<string, unknown>>): ITelemetryDashboardDefinition {
  const slug = telemetryText(input.slug, 'dashboard slug', { max: 80 });
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new TelemetryQueryError('Dashboard slug must contain lowercase letters, digits and hyphens', 0);
  }
  if (!Array.isArray(input.widgets) || input.widgets.length > QUERY_MAX_BATCH_SIZE) {
    throw new TelemetryQueryError(`A dashboard accepts up to ${QUERY_MAX_BATCH_SIZE} widgets`, 0);
  }
  const widgets = input.widgets.map(readWidget);
  if (new Set(widgets.map(({ id }) => id)).size !== widgets.length) {
    throw new TelemetryQueryError('Dashboard widget IDs must be unique', 0);
  }
  return {
    slug, widgets, title: telemetryText(input.title, 'dashboard title', { max: 120 }),
    description: telemetryText(input.description ?? '', 'dashboard description', { max: 500, allowEmpty: true }),
  };
}

function missing(): never {
  throw new CallerFetchError(404, 'NOT_FOUND', 'No such telemetry record');
}

function alertConflict(): never {
  throw new CallerFetchError(409, 'ALERT_CONFLICT', 'The rule changed or the project already has 12 enabled rules');
}

function dashboardConflict(): never {
  throw new CallerFetchError(409, 'DASHBOARD_CONFLICT', 'The dashboard was changed');
}

function slugConflict(): never {
  throw new CallerFetchError(409, 'DASHBOARD_SLUG_IN_USE', 'That dashboard slug is already in use');
}

/** Bound to the current project's app database. No client input can select a project. */
export class TelemetryManagement {
  private readonly alerts: SqlProjectTelemetryAlerts;

  private readonly dashboards: SqlProjectTelemetryDashboards;

  constructor(private readonly db: IDatabase, private readonly projectId: string) {
    this.alerts = new SqlProjectTelemetryAlerts(db);
    this.dashboards = new SqlProjectTelemetryDashboards(db);
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      await this.db.migrate(TELEMETRY_MIGRATIONS);
      return await operation();
    } catch (error) {
      if (error instanceof CallerFetchError) throw error;
      if (error instanceof TelemetryQueryError) throw new CallerFetchError(400, 'INVALID_QUERY', error.message);
      if (error instanceof Error && /unique constraint/i.test(error.message)) return slugConflict();
      // Keep database internals and statements out of the action response.
      throw new CallerFetchError(503, 'TELEMETRY_STORE_UNAVAILABLE', 'The telemetry database is unavailable');
    }
  }

  listAlerts(): Promise<readonly ITelemetryAlertRule[]> {
    return this.run(() => listTelemetryAlertRules(this.projectId, this.alerts));
  }

  async active(batch: TQueryBatch): Promise<readonly IActiveTelemetryAlert[]> {
    return activeAlerts(await this.listAlerts(), batch);
  }

  listDashboards(): Promise<{ dashboards: readonly ITelemetryDashboard[] }> {
    return this.run(async () => ({ dashboards: await this.dashboards.list(this.projectId) }));
  }

  saveDashboard(input: TSaveDashboard): Promise<ITelemetryDashboard> {
    return this.run(() => this.editDashboard({ ...input }, { createOnly: false }));
  }

  change({ resource, method, id, value }: IChangeInput): Promise<unknown> {
    return this.run(async () => {
      if (method === 'DELETE' && id) {
        if (resource === 'alerts') return this.removeAlert(id);
        return await this.dashboards.remove(this.projectId, id) ? null : missing();
      }
      const record = telemetryRecord(value);
      const max = resource === 'alerts' ? 8192 : 98304;
      if (new TextEncoder().encode(JSON.stringify(record)).length > max) {
        throw new CallerFetchError(413, 'PAYLOAD_TOO_LARGE', 'Record exceeds its size limit');
      }
      return resource === 'alerts' ? this.editAlert(record, id) : this.editDashboard(record, { id, createOnly: !id });
    });
  }

  private async editAlert(body: Readonly<Record<string, unknown>>, id?: string): Promise<ITelemetryAlertRule> {
    const existing = id ? await this.alerts.get(this.projectId, id) ?? defaultTelemetryAlert(id) : undefined;
    if (id && !existing) return missing();
    const definition = readTelemetryAlert({ ...existing, ...body });
    const saved = await this.alerts.put(this.projectId, { ...definition, id: id ?? crypto.randomUUID() }, existing?.revision ?? 0);
    return saved ? publicTelemetryAlert(saved) : alertConflict();
  }

  private async removeAlert(id: string): Promise<null> {
    const fallback = defaultTelemetryAlert(id);
    if (!fallback) return await this.alerts.remove(this.projectId, id) ? null : missing();
    // A disabled override prevents a deleted built-in from returning after a reload.
    const current = await this.alerts.get(this.projectId, id) ?? fallback;
    const saved = await this.alerts.put(this.projectId, { ...current, enabled: false }, current.revision);
    return saved ? null : alertConflict();
  }

  private async editDashboard(body: Readonly<Record<string, unknown>>, { id, createOnly }: {
    readonly id?: string; readonly createOnly: boolean;
  }): Promise<ITelemetryDashboard> {
    const existing = id ? await this.dashboards.get(this.projectId, id) : null;
    if (id && !existing) return missing();
    if (existing && body.updatedAtMs !== undefined && body.updatedAtMs !== existing.updatedAtMs) return dashboardConflict();
    const definition = readDashboard({ ...existing, ...body });
    const dashboard = { ...definition, id: id ?? crypto.randomUUID(), updatedAtMs: Date.now() };
    if (!existing) return await this.dashboards.save(this.projectId, dashboard, createOnly) ?? slugConflict();
    return await this.dashboards.update(this.projectId, dashboard, existing.updatedAtMs) ?? dashboardConflict();
  }
}
