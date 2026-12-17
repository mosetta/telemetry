import { testDatabase } from './database';
import { describe, expect, it, vi } from 'vitest';
import { TELEMETRY_HEALTH_WINDOWS, TELEMETRY_MQL_GUIDE, TELEMETRY_QUERY_RETENTION, telemetryHealthQueries, TelemetryQueryParser } from '../server/src/query';
import type { ITelemetryMqlBatchItem } from '../server/src/query';
import service from '../tiles/telemetryWorkspace/telemetryWorkspace.server';

const TELEMETRY_PATH = '/__mosetta__/bindings/collector';

const PERSON = { id: 'editor', via: 'oidc', login: 'editor' };
const FROM = '2026-12-11T00:00:00.000Z';
const TO = '2026-12-12T00:00:00.000Z';
const META = { source: 'raw', from: FROM, to: TO, warnings: [] };
const ANNOTATED_ERROR = { ts: TO, route: '/checkout', nodeId: 'purchase', symbolicated: { frames: [{ file: 'checkout.tsx' }] } };

const error = (code: string, message: string, status: number): Response => Response.json({ error: { code, message } }, { status });

function fixture() {
  const database = testDatabase();
  const fetch = vi.fn(async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.hostname === 'disabled.projects.test') return error('TELEMETRY_UNAVAILABLE', 'Telemetry is unavailable', 503);
    if (url.pathname === `${TELEMETRY_PATH}/schema`) {
      return Response.json({ fields: ['trace', 'event', 'attrs.<key>'], retention: TELEMETRY_QUERY_RETENTION, mql: TELEMETRY_MQL_GUIDE });
    }
    if (url.pathname === `${TELEMETRY_PATH}/pipeline`) return Response.json({ routes: [] });
    if (url.pathname.endsWith('/query') && request.method === 'POST') {
      const body = await request.clone().json() as { q?: string; queries?: ITelemetryMqlBatchItem[] };
      if (body.queries) {
        return Response.json({ results: body.queries.map(({ id, q }) => ({
          id,
          dataset: id === 'bad'
            ? { kind: 'events', rows: [ANNOTATED_ERROR], meta: META, query: q }
            : { kind: 'table', rows: id === 'errors' ? [{ error: 'bad', errors: 5 }]
              : id === 'tile-errors' ? [{ route: '/checkout', page: 'checkout', node: 'purchase', count: 5, brand: '@shop/ui', version: '1.0' }] : [], meta: META, query: q },
        })) });
      }
      return Response.json({ kind: 'events', rows: [ANNOTATED_ERROR, { ...ANNOTATED_ERROR, ts: FROM }], meta: META, query: body.q });
    }
    return error('NOT_FOUND', 'No route', 404);
  });
  const call = (action: string, input: object = {}, options: {
    anonymous?: boolean; projectId?: string; permission?: string; scopeId?: string; disabled?: boolean; offline?: boolean;
  } = {}) => {
    const { anonymous, projectId = 'shop', permission = 'content.edit', scopeId = '*', disabled } = options;
    const may = [{ projectId, permission, scopeId }];
    const headers = {
      'content-type': 'application/json',
      'x-mosetta-project-access': JSON.stringify({ projectId: 'shop', scopeIds: ['common'] }),
      ...(anonymous ? {} : { 'x-mosetta-identity': JSON.stringify({ ...PERSON, may }) }),
    };
    const host = disabled ? 'disabled' : 'shop';
    return service.fetch(new Request(`https://${host}.projects.test/api/server-action/@mosetta/telemetry@0.1.1/telemetryWorkspace/server/${action}`, {
      method: 'POST', headers, body: JSON.stringify(input),
    }), { DATABASE: disabled ? undefined : database, CALLER_OUTBOUND: options.offline ? null : { fetch } });
  };
  return { call, fetch, database };
}

describe('MCP project telemetry', () => {
  it('keeps the store available without sending private queries to a public site', async () => {
    const f = fixture();
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected public request'));
    try {
      const disconnected = { offline: true };
      const alerts = await f.call('readView', { view: 'alerts/active' }, disconnected);
      expect(alerts.status).toBe(200);
      expect(await alerts.json()).toEqual({ alerts: [], unavailable: true });
      const badges = await f.call('entityBadges', { entities: [{ kind: 'page', id: 'one' }] }, disconnected);
      expect(await badges.json()).toEqual([]);
      expect((await f.call('listDashboards', {}, disconnected)).status).toBe(200);
      expect((await f.call('readSchema', {}, disconnected)).status).toBe(424);
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  });

  it('uses valid MQL in every shared Workbench Health preset', () => {
    for (const window of TELEMETRY_HEALTH_WINDOWS) {
      for (const group of ['route', 'tile'] as const) {
        for (const { q } of telemetryHealthQueries({ window, group })) {
          expect(TelemetryQueryParser.parse(q), q).toMatchObject({ ok: true });
        }
      }
    }
  });

  it('describes bounded actions and reads project schema @action:telemetry.schema', async () => {
    const f = fixture();
    const response = await service.fetch(new Request('https://shop.projects.test/', { headers: { 'x-mosetta-describe': '1' } }));
    const { actions } = await response.json();
    expect(actions).toHaveLength(10);
    expect(actions.filter((action) => action.mcp)).toHaveLength(6);
    expect(actions.find((action) => action.name === 'entityBadges').provides).toEqual(['mosetta.entity-badges']);
    expect(actions.find((action) => action.name === 'experimentResults')).toMatchObject({
      provides: ['mosetta.experiment-results'], readOnly: true,
    });
    for (const action of actions) {
      expect(action.capabilities).toEqual(['host.outbound']);
      expect(action.input.type).toBe('object');
      expect(action.input.properties).not.toHaveProperty('site');
    }
    const schema = await (await f.call('readSchema')).json();
    expect(schema).toMatchObject({ retention: { rawDays: 14, rollupDays: 180, rollupFields: ['route', 'name', 'stage'] }, mql: TELEMETRY_MQL_GUIDE });
  });

  it('forwards a batch once and prevents payload fields from selecting a foreign project @action:telemetry.query', async () => {
    const f = fixture();
    const queries = [{ id: 'count', q: '| count', from: FROM, to: TO }, { id: 'raw', q: '' }];
    expect((await f.call('query', { queries: queries.map((query) => ({ ...query, projectId: 'victim' })) })).status).toBe(400);
    expect((await f.call('query', { q: '', queries })).status).toBe(400);
    const result = await (await f.call('query', { queries })).json();
    expect(result).toMatchObject({ results: [{ id: 'count' }, { id: 'raw' }] });
    expect(f.fetch).toHaveBeenCalledTimes(1);
    const request = f.fetch.mock.calls[0][0];
    expect(request.url).toBe(`https://shop.projects.test${TELEMETRY_PATH}/query`);
    expect(request.method).toBe('POST');
    expect(await request.json()).toEqual({ queries });
  });

  it('answers the experiment results point with MQL batches that never name a project @action:telemetry.experimentResults', async () => {
    const f = fixture();
    f.fetch.mockImplementation(async (request: Request) => {
      const body = await request.clone().json() as { queries: ITelemetryMqlBatchItem[] };
      return Response.json({ results: body.queries.map(({ id }) => ({
        id,
        dataset: {
          kind: 'table', meta: META, query: '',
          rows: id === 'goals' ? [{ event: 'signup', count: 3 }] : id === 'shown0' ? [{ 'data.branch': 'A', count: 40, visitors: 35 }] : [],
        },
      })) });
    });
    const input = { window: '24h', goal: 'signup', experiments: [{ reference: '@mosetta/experiments:pricing', branches: ['A', 'B'] }] };
    expect((await f.call('experimentResults', { ...input, projectId: 'victim' })).status).toBe(400);
    expect((await f.call('experimentResults', { ...input, experiments: [{ reference: 'plain', branches: ['A'] }] })).status).toBe(400);
    expect((await f.call('experimentResults', { ...input, window: '30d' })).status).toBe(400);
    expect((await f.call('experimentResults', { ...input, goal: 'x | count' })).status).toBe(400);
    expect(f.fetch).not.toHaveBeenCalled();
    // Reading needs any grant on this project, as for every query.
    expect(await (await f.call('experimentResults', input, { permission: 'content.read' })).json()).toMatchObject({
      window: '24h', goal: 'signup', from: FROM, to: TO, goals: ['signup'],
      results: [{
        reference: '@mosetta/experiments:pricing', status: 'low-sample',
        branches: [{ branch: 'A', exposures: 40, visitors: 35, conversions: null }, { branch: 'B', exposures: 0, visitors: 0, conversions: null }],
      }],
    });
    expect(f.fetch).toHaveBeenCalledTimes(1);
    const request = f.fetch.mock.calls[0][0] as Request;
    expect(request.url).toBe(`https://shop.projects.test${TELEMETRY_PATH}/query`);
    expect(await request.json()).toEqual({ queries: [
      { id: 'goals', q: 'last=24h not has:experimentsPreview | stats count by name | sort count desc | limit 60' },
      { id: 'shown0', q: 'last=24h event=exposure and attrs.experiment="@mosetta/experiments:pricing" and not has:experimentsPreview | stats count, visitors by attrs.branch' },
      { id: 'goal0_0', q: 'last=24h (event=exposure and attrs.experiment="@mosetta/experiments:pricing" and not has:experimentsPreview and attrs.branch="A") or event="signup"'
        + ' | funnel (event=exposure and attrs.experiment="@mosetta/experiments:pricing" and not has:experimentsPreview and attrs.branch="A") -> (event="signup")' },
      { id: 'goal0_1', q: 'last=24h (event=exposure and attrs.experiment="@mosetta/experiments:pricing" and not has:experimentsPreview and attrs.branch="B") or event="signup"'
        + ' | funnel (event=exposure and attrs.experiment="@mosetta/experiments:pricing" and not has:experimentsPreview and attrs.branch="B") -> (event="signup")' },
    ] });
    // Without a collector binding the palette says so; the reader keeps working without results.
    expect((await f.call('experimentResults', input, { offline: true })).status).toBe(424);
  });

  it('returns grouped health, active alerts, symbolicated samples and chronological trace events @action:telemetry.health @action:telemetry.trace', async () => {
    const f = fixture();
    const result = await (await f.call('health', { window: '24h' })).json();
    expect(result).toMatchObject({
      pages: { query: expect.stringContaining('by route') }, tiles: { query: expect.stringContaining('by tileBrand') },
      topErrors: { rows: [{ error: 'bad', errors: 5 }] }, errorSamples: { bad: ANNOTATED_ERROR },
      alerts: [{ route: '/checkout', value: 5 }],
    });
    const trace = await (await f.call('trace', { traceId: 'trace-1234' })).json();
    expect(trace).toMatchObject({
      query: 'last=14d traceId="trace-1234" | limit 200', rows: [{ ...ANNOTATED_ERROR, ts: FROM }, ANNOTATED_ERROR],
    });
  });

  it.each([
    ['readSchema', {}], ['query', { q: '| count' }], ['health', {}], ['trace', { traceId: 'x' }],
    ['listDashboards', {}], ['saveDashboard', { slug: 'checkout', title: 'Checkout', widgets: [] }],
    ['entityBadges', { entities: [{ id: 'a', kind: 'page' }] }], ['readView', { view: 'alerts' }], ['changeView', { resource: 'alerts', method: 'DELETE', id: 'one' }],
    ['experimentResults', { window: '24h', experiments: [{ reference: '@mosetta/experiments:pricing', branches: ['A'] }] }],
  ] as const)('rejects invalid input, anonymous and foreign callers, preserves unavailable status for %s', async (action, input) => {
    const f = fixture();
    expect((await f.call(action, { ...input, site: 'victim' })).status).toBe(400);
    expect((await f.call(action, input, { anonymous: true })).status).toBe(401);
    expect((await f.call(action, input, { projectId: 'other' })).status).toBe(403);
    expect(f.fetch).not.toHaveBeenCalled();
    const disabled = await f.call(action, input, { disabled: true });
    expect(disabled.status).toBe(503);
    const code = ['readSchema', 'query', 'trace', 'experimentResults'].includes(action) ? 'TELEMETRY_UNAVAILABLE' : 'TELEMETRY_STORE_UNAVAILABLE';
    expect(await disabled.json()).toMatchObject({ error: { code: action === 'health' ? expect.stringMatching(/^TELEMETRY_(STORE_)?UNAVAILABLE$/) : code } });
  });

  it('manages validated dashboards @action:telemetry.save @action:telemetry.list', async () => {
    const f = fixture();
    const dashboard = { slug: 'checkout', title: 'Checkout', widgets: [] };
    const widget = { id: 'errors', title: 'Errors', viz: 'kpi' };
    expect((await f.call('saveDashboard', dashboard, { permission: 'content.read' })).status).toBe(403);
    expect((await f.call('saveDashboard', dashboard, { scopeId: 'common' })).status).toBe(403);
    expect(f.fetch).not.toHaveBeenCalled();
    const invalid = await f.call('saveDashboard', { ...dashboard, widgets: [{ ...widget, query: '| nonsense' }] });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: 'INVALID_QUERY' } });
    const saved = await f.call('saveDashboard', { ...dashboard, widgets: [{ ...widget, query: '| errors' }] }, {
      permission: '@mosetta/telemetry.manage',
    });
    expect(await saved.json()).toMatchObject({ id: expect.any(String), slug: 'checkout', widgets: [{ ...widget, query: '| errors' }] });
    expect(await (await f.call('listDashboards', {}, { permission: 'content.read' })).json()).toMatchObject({ dashboards: [{ slug: 'checkout' }] });
    expect(f.fetch).not.toHaveBeenCalled();
  });

  it('scopes Workbench requests and preserves conditional writes @action:telemetry.views @action:telemetry.change', async () => {
    const f = fixture();
    const deletion = { resource: 'alerts', id: 'one', method: 'DELETE' };
    expect((await f.call('changeView', { ...deletion, id: '../schema' })).status).toBe(400);
    expect((await f.call('changeView', deletion, { permission: 'content.read' })).status).toBe(403);
    expect((await f.call('readView', { view: 'alerts' })).status).toBe(200);
    expect((await f.call('readView', { view: 'pipeline', q: 'a/b' })).status).toBe(200);
    expect((await f.call('changeView', deletion)).status).toBe(404);
    expect((await f.call('changeView', { ...deletion, id: 'tile-errors' })).status).toBe(200);
    expect(await (await f.call('readView', { view: 'alerts' })).json()).toMatchObject({
      alerts: expect.arrayContaining([expect.objectContaining({ id: 'tile-errors', enabled: false })]),
    });
    const created = await f.call('changeView', { resource: 'dashboards', method: 'POST', value: { title: 'A', slug: 'a', widgets: [] } });
    expect(created.status).toBe(200);
    const saved = await created.json();
    const update = { resource: 'dashboards', method: 'PATCH', id: saved.id, value: { title: 'Updated', updatedAtMs: saved.updatedAtMs } };
    expect((await f.call('changeView', update)).status).toBe(200);
    expect((await f.call('changeView', update)).status).toBe(409);
    expect(await (await f.call('listDashboards')).json()).toMatchObject({ dashboards: [{ title: 'Updated' }] });
    expect((await f.call('changeView', { resource: 'dashboards', method: 'POST', value: { title: 'B', slug: 'a', widgets: [] } })).status).toBe(409);
    expect(f.fetch).toHaveBeenCalledTimes(1); // Only the pipeline needs the collector.
  });

  it('resolves all three badge targets with a single MQL batch and a single rule read @action:telemetry.badges', async () => {
    const f = fixture();
    const input = {
      entities: [
        { kind: 'page', id: 'checkout', pattern: '/checkout' },
        { kind: 'block', id: 'purchase', page: 'checkout' },
        { kind: 'block', id: 'purchase', page: 'pricing' },
        { kind: 'palette', id: '@shop/ui', version: '1.0' },
        ...Array.from({ length: 50 }, (_, i) => ({ kind: 'page', id: 'missing' + i })),
      ],
    };
    const response = await f.call('entityBadges', input);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject(['checkout', 'purchase', '@shop/ui'].map((entityId) => ({
      entityId, label: '5', tone: 'danger', href: expect.stringContaining('/workbench/telemetry?'),
    })));
    expect(f.database.query).toHaveBeenCalledTimes(1);
    expect(f.fetch).toHaveBeenCalledTimes(1);
    const muted = await f.call('changeView', {
      method: 'PATCH', resource: 'alerts', id: 'tile-errors', value: { mutedUntilMs: Date.now() + 60000 },
    });
    expect(muted.status).toBe(200);
    expect(await (await f.call('entityBadges', input)).json()).toEqual([]);
  });
});
