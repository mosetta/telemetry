import { CallerFetchError } from '@mosetta/server-action/core';
import type { IServerSide } from '@mosetta/server-action/server';
import type { ISiteOfCall } from '@mosetta/server-action/core';
import type { ITelemetry } from '@mosetta/telemetry-core';
import { telemetryQueryRunEvent } from '../telemetryQueryBar/telemetryQueryBar.events';
import { entityBadges, type IBadgeInput } from './entityBadges';
import { TELEMETRY_TOKEN, DATABASE_TOKEN, type IDatabase, defineServerSide, DiInject, DiServerAction, ServerAction, SITE_TOKEN } from '@mosetta/server-action/server';
import type { ICreateSchema, IServerActionAccess, IServerActionPayload } from '@mosetta/server-action/server';
import { TELEMETRY_MANAGE_PERMISSION, type ITelemetryDashboard } from '../../server/src/management';
import {
  EXPERIMENT_RESULTS_POINT, EXPERIMENT_RESULT_WINDOWS, QUERY_MAX_BATCH_SIZE, QUERY_MAX_LENGTH,
} from '../../server/src/query';
import type { IExperimentResults, IExperimentResultsQuery } from '../../server/src/query';
import type { IProjectTelemetryCatalog } from '../../server/src/schema';
import { TelemetryApi } from './telemetryApi';
import { badgesToken, changeToken, healthToken, listToken, queryToken, resultsToken, saveToken, schemaToken, traceToken, viewsToken } from './telemetryCommon';
import type { IChangeInput, IHealthInput, IQueryInput, ITraceInput, IViewsInput, TQueryResult, TSaveDashboard } from './telemetryCommon';

const capabilities = ['host.outbound'] as const;
function tool(name: string, description: string, readOnly = true) {
  return { capabilities, readOnly, description, mcp: { name, description, readOnly } };
}

function targetOf(request: Request): string | null {
  const raw = request.headers.get('x-mosetta-project-access');
  if (!raw) return null;
  try {
    const target = JSON.parse(raw) as { projectId?: unknown };
    return typeof target?.projectId === 'string' && target.projectId ? target.projectId : null;
  } catch {
    // Invalid assertions never grant access to the project.
    return null;
  }
}

abstract class TelemetryAction<T, R> extends ServerAction<T, R> {
  protected api!: TelemetryApi;

  constructor(private readonly site: ISiteOfCall, private readonly db: IDatabase, private readonly write = false) {
    super();
  }

  authorize({ request, caller }: IServerActionAccess<T>): boolean {
    const projectId = targetOf(request);
    if (!projectId || !Array.isArray(caller?.may)) return false;
    const allowed = caller.may.some((grant: unknown) => {
      if (!grant || typeof grant !== 'object') return false;
      const { projectId: target, permission, scopeId } = grant as Record<string, unknown>;
      if (target !== projectId || typeof permission !== 'string' || !permission || typeof scopeId !== 'string' || !scopeId) return false;
      return !this.write || (scopeId === '*' && (permission === '*' || permission === TELEMETRY_MANAGE_PERMISSION || permission === 'content.edit'));
    });
    if (allowed) this.api = new TelemetryApi(this.site, this.db, projectId);
    return allowed;
  }
}

/** @action-case telemetry.schema [auth,validation,happy,error] — Read project fields, events, retention and MQL help */
@DiServerAction(schemaToken, tool('telemetry_schema', 'Read project fields, palette events, retention and MQL examples.'))
export class ReadSchema extends TelemetryAction<{}, IProjectTelemetryCatalog> {
  constructor(@DiInject(SITE_TOKEN) site: ISiteOfCall, @DiInject(DATABASE_TOKEN) db: IDatabase) { super(site, db); }

  createSchema({ builder: z }: ICreateSchema) { return z.object({}).strict(); }

  action() { return this.api.request<IProjectTelemetryCatalog>('schema'); }
}

/** @action-case telemetry.query [auth,validation,happy,error] — Execute a single MQL query or a batch */
@DiServerAction(queryToken, tool('telemetry_query', 'Run one MQL query (q with optional ISO bounds) or up to 12 queries (id, q, from, to). Use telemetry_schema for examples.'))
export class Query extends TelemetryAction<IQueryInput, TQueryResult> {
  constructor(
    @DiInject(SITE_TOKEN) site: ISiteOfCall,
    @DiInject(DATABASE_TOKEN) db: IDatabase,
    @DiInject(TELEMETRY_TOKEN) private readonly trace: ITelemetry,
  ) { super(site, db); }

  createSchema({ builder: z }: ICreateSchema) {
    const q = z.string().max(QUERY_MAX_LENGTH);
    const bound = z.string().datetime({ offset: true }).optional();
    const item = z.object({ id: z.string().min(1), q, from: bound, to: bound }).strict();
    return z.object({
      q: q.optional(), from: bound, to: bound,
      queries: z.array(item).min(1).max(QUERY_MAX_BATCH_SIZE).optional(),
    }).strict().refine((value) => value.queries
      ? value.q === undefined && !value.from && !value.to : value.q !== undefined, 'Provide q or queries');
  }

  action({ input }: IServerActionPayload<IQueryInput>) {
    this.trace.emit(telemetryQueryRunEvent, { batchSize: input.queries?.length ?? 1 });
    return this.api.request<TQueryResult>('query', input);
  }
}

/** @action-case telemetry.health [auth,validation,happy,error] — Summarize errors and active alerts */
@DiServerAction(healthToken, tool('site_health', 'Compare site health by page and tile version, with top errors, symbolicated samples and active alerts.'))
export class SiteHealth extends TelemetryAction<IHealthInput, unknown> {
  constructor(@DiInject(SITE_TOKEN) site: ISiteOfCall, @DiInject(DATABASE_TOKEN) db: IDatabase) { super(site, db); }

  createSchema({ builder: z }: ICreateSchema) { return z.object({ window: z.enum(['1h', '24h', '7d']).optional() }).strict(); }

  action({ input }: IServerActionPayload<IHealthInput>) { return this.api.health(input); }
}

/** @action-case telemetry.trace [auth,validation,happy,error] — Retrieve a trace in chronological order */
@DiServerAction(traceToken, tool('lookup_trace', 'Read up to 200 events for a trace ID over the last 14 days with available symbolicated stack frames.'))
export class LookupTrace extends TelemetryAction<ITraceInput, unknown> {
  constructor(@DiInject(SITE_TOKEN) site: ISiteOfCall, @DiInject(DATABASE_TOKEN) db: IDatabase) { super(site, db); }

  createSchema({ builder: z }: ICreateSchema) { return z.object({ traceId: z.string().regex(/^\S{1,64}$/) }).strict(); }

  action({ input }: IServerActionPayload<ITraceInput>) { return this.api.trace(input.traceId); }
}

/** @action-case telemetry.list [auth,validation,happy,error] — List saved dashboards and widgets */
@DiServerAction(listToken, tool('list_dashboards', 'List the saved dashboards and MQL widget definitions for this project.'))
export class ListDashboards extends TelemetryAction<{}, { dashboards: readonly ITelemetryDashboard[] }> {
  constructor(@DiInject(SITE_TOKEN) site: ISiteOfCall, @DiInject(DATABASE_TOKEN) db: IDatabase) { super(site, db); }

  createSchema({ builder: z }: ICreateSchema) { return z.object({}).strict(); }

  action() { return this.api.management.listDashboards(); }
}

/** @action-case telemetry.save [auth,validation,happy,error] — Save a validated dashboard by slug */
@DiServerAction(saveToken, tool('save_dashboard', 'Create or replace the dashboard with this slug. Preview each widget with telemetry_query before saving.', false))
export class SaveDashboard extends TelemetryAction<TSaveDashboard, ITelemetryDashboard> {
  constructor(@DiInject(SITE_TOKEN) site: ISiteOfCall, @DiInject(DATABASE_TOKEN) db: IDatabase) { super(site, db, true); }

  createSchema({ builder: z }: ICreateSchema) {
    const title = z.string().min(1).max(120);
    const widget = z.object({
      id: z.string().regex(/^[\w-]+$/).max(64), title, viz: z.enum(['kpi', 'timeseries', 'table', 'funnel']),
      query: z.string().max(QUERY_MAX_LENGTH), span: z.union([z.literal(1), z.literal(2)]).optional(),
    }).strict();
    return z.object({
      slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80), title,
      description: z.string().max(500).optional(), widgets: z.array(widget).max(QUERY_MAX_BATCH_SIZE),
    }).strict();
  }

  action({ input }: IServerActionPayload<TSaveDashboard>) { return this.api.management.saveDashboard(input); }
}

/** @action-case telemetry.views [auth,validation,happy,error] — Read alert rules, active alerts or pipeline */
@DiServerAction(viewsToken, { capabilities, readOnly: true, description: 'Read Workbench telemetry views.' })
export class ReadView extends TelemetryAction<IViewsInput, unknown> {
  constructor(@DiInject(SITE_TOKEN) site: ISiteOfCall, @DiInject(DATABASE_TOKEN) db: IDatabase) { super(site, db); }

  createSchema({ builder: z }: ICreateSchema) {
    return z.object({
      view: z.enum(['alerts', 'alerts/active', 'pipeline']),
      q: z.string().max(QUERY_MAX_LENGTH).optional(), from: z.string().datetime().optional(),
    }).strict();
  }

  action({ input }: IServerActionPayload<IViewsInput>) { return this.api.view(input); }
}

/** @action-case telemetry.change [auth,validation,happy,error] — Apply conditional changes to alerts and dashboards */
@DiServerAction(changeToken, { capabilities, description: 'Create, edit or remove a rule or dashboard in Workbench.' })
export class ChangeView extends TelemetryAction<IChangeInput, unknown> {
  constructor(@DiInject(SITE_TOKEN) site: ISiteOfCall, @DiInject(DATABASE_TOKEN) db: IDatabase) { super(site, db, true); }

  createSchema({ builder: z }: ICreateSchema) {
    return z.object({
      resource: z.enum(['alerts', 'dashboards']), method: z.enum(['POST', 'PATCH', 'DELETE']),
      id: z.string().regex(/^[\w-]+$/).max(128).optional(), value: z.record(z.unknown()).optional(),
    }).strict().refine(({ method, id, value }) =>
      (method === 'POST') === (id === undefined) && (method === 'DELETE') === (value === undefined));
  }

  action({ input }: IServerActionPayload<IChangeInput>) { return this.api.management.change(input); }
}

/** @action-case telemetry.experimentResults [auth,validation,happy,error] — Count exposures and conversions per experiment branch */
@DiServerAction(resultsToken, {
  capabilities, readOnly: true, description: 'Exposures and conversions per experiment branch, read with MQL.',
  provides: EXPERIMENT_RESULTS_POINT,
})
export class ExperimentResults extends TelemetryAction<IExperimentResultsQuery, IExperimentResults> {
  constructor(@DiInject(SITE_TOKEN) site: ISiteOfCall, @DiInject(DATABASE_TOKEN) db: IDatabase) { super(site, db); }

  createSchema({ builder: z }: ICreateSchema) {
    const word = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
    return z.object({
      window: z.enum(EXPERIMENT_RESULT_WINDOWS),
      goal: z.string().regex(word).max(96).optional(),
      experiments: z.array(z.object({
        reference: z.string().regex(/^@[^\s:,=]+:[^\s:,=]+$/).max(160),
        branches: z.array(z.string().regex(word).max(64)).min(1).max(3),
      }).strict()).min(1).max(12),
    }).strict();
  }

  action({ input }: IServerActionPayload<IExperimentResultsQuery>) { return this.api.experimentResults(input); }
}

/** @action-case telemetry.badges [auth,validation,happy,error] — Match a complete Workbench screen to active alerts */
@DiServerAction(badgesToken, {
  capabilities, readOnly: true, description: 'Active alerts for pages, blocks and palettes.', provides: 'mosetta.entity-badges',
})
export class EntityBadges extends TelemetryAction<IBadgeInput, unknown> {
  constructor(@DiInject(SITE_TOKEN) site: ISiteOfCall, @DiInject(DATABASE_TOKEN) db: IDatabase) { super(site, db); }

  createSchema({ builder: z }: ICreateSchema) {
    const entity = z.object({
      kind: z.enum(['page', 'block', 'palette']), id: z.string().min(1).max(512),
      pattern: z.string().max(2048).optional(), page: z.string().max(512).nullable().optional(),
      version: z.string().max(128).optional(),
    }).strict();
    return z.object({ entities: z.array(entity).max(1000) }).strict();
  }

  async action({ input }: IServerActionPayload<IBadgeInput>) {
    if (!input.entities.length) return [];
    const snapshot = await this.api.alertSnapshot();
    return entityBadges(input, snapshot.alerts);
  }
}

const actions = defineServerSide({
  services: [ReadSchema, Query, SiteHealth, LookupTrace, ListDashboards, SaveDashboard, ReadView, ChangeView, EntityBadges, ExperimentResults],
});

// Site callbacks otherwise fall back to a public fetch. A private collector must never do that.
const offline = {
  async fetch(): Promise<Response> {
    throw new CallerFetchError(424, 'COLLECTOR_NOT_CONFIGURED', 'The host has no collector connection.');
  },
};

const workspace: IServerSide = {
  services: actions.services,
  fetch(request, env, ctx) {
    return actions.fetch(request, env?.CALLER_OUTBOUND ? env : { ...env, CALLER_OUTBOUND: offline }, ctx);
  },
};

export default workspace;
