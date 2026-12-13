import { describe, expect, it, vi } from 'vitest';
import { TELEMETRY_HEALTH_WINDOWS, TELEMETRY_MQL_GUIDE, TELEMETRY_QUERY_RETENTION, telemetryHealthQueries, TelemetryQueryParser } from '@mosetta/telemetry/query';
import type { ITelemetryMqlBatchItem } from '@mosetta/telemetry/query';
import service from '../tiles/telemetryWorkspace/telemetryWorkspace.server';

const TELEMETRY_PATH = '/__mosetta__/telemetry';

const PERSON = { id: 'editor', via: 'oidc', login: 'editor' };
const FROM = '2026-12-11T00:00:00.000Z';
const TO = '2026-12-12T00:00:00.000Z';
const META = { source: 'raw', from: FROM, to: TO, warnings: [] };
const ANNOTATED_ERROR = { ts: TO, route: '/checkout', nodeId: 'purchase', symbolicated: { frames: [{ file: 'checkout.tsx' }] } };

const error = (code: string, message: string, status: number): Response => Response.json({ error: { code, message } }, { status });

function fixture() {
  const fetch = vi.fn(async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.hostname === 'disabled.projects.test') return error('TELEMETRY_UNAVAILABLE', 'Telemetry is unavailable', 503);
    if (url.pathname === `${TELEMETRY_PATH}/schema`) {
      return Response.json({ fields: ['trace', 'event', 'attrs.<key>'], retention: TELEMETRY_QUERY_RETENTION, mql: TELEMETRY_MQL_GUIDE });
    }
    if (url.pathname === `${TELEMETRY_PATH}/alerts/active`) return Response.json({ alerts: [{ route: '/checkout', value: 5 }] });
    if (url.pathname === `${TELEMETRY_PATH}/alerts`) return Response.json({ alerts: [] });
    if (url.pathname === `${TELEMETRY_PATH}/alerts/one`) return new Response(null, { status: 204 });
    if (url.pathname === `${TELEMETRY_PATH}/pipeline`) return Response.json({ routes: [] });
    if (url.pathname === `${TELEMETRY_PATH}/dashboards`) {
      if (request.method === 'GET') return Response.json({ dashboards: [{ slug: 'checkout' }] });
      const body = await request.json() as { widgets: { query: string }[] };
      if (body.widgets.some((widget) => !TelemetryQueryParser.parse(widget.query).ok)) {
        return error('INVALID_QUERY', 'The widget contains invalid MQL', 400);
      }
      return Response.json({ id: 'dashboard-1', ...body });
    }
    if (url.pathname.endsWith('/query') && request.method === 'POST') {
      const body = await request.clone().json() as { q?: string; queries?: ITelemetryMqlBatchItem[] };
      if (body.queries) {
        return Response.json({ results: body.queries.map(({ id, q }) => ({
          id,
          dataset: id === 'bad'
            ? { kind: 'events', rows: [ANNOTATED_ERROR], meta: META, query: q }
            : { kind: 'table', rows: id === 'errors' ? [{ error: 'bad', errors: 5 }] : [], meta: META, query: q },
        })) });
      }
      return Response.json({ kind: 'events', rows: [ANNOTATED_ERROR, { ...ANNOTATED_ERROR, ts: FROM }], meta: META, query: body.q });
    }
    return error('NOT_FOUND', 'No route', 404);
  });
  const call = (action: string, input: object = {}, options: {
    anonymous?: boolean; projectId?: string; permission?: string; scopeId?: string; disabled?: boolean;
  } = {}) => {
    const { anonymous, projectId = 'shop', permission = 'content.edit', scopeId = '*', disabled } = options;
    const may = [{ projectId, permission, scopeId }];
    const headers = {
      'content-type': 'application/json',
      'x-mosetta-project-access': JSON.stringify({ projectId: 'shop', scopeIds: ['common'] }),
      ...(anonymous ? {} : { 'x-mosetta-identity': JSON.stringify({ ...PERSON, may }) }),
    };
    const host = disabled ? 'disabled' : 'shop';
    return service.fetch(new Request(`https://${host}.projects.test/api/server-action/@mosetta/telemetry-app@0.0.1/telemetryWorkspace/server/${action}`, {
      method: 'POST', headers, body: JSON.stringify(input),
    }), { CALLER_OUTBOUND: { fetch } });
  };
  return { call, fetch };
}

describe('MCP project telemetry', () => {
  it('uses valid MQL in every shared Workbench Health preset', () => {
    for (const window of TELEMETRY_HEALTH_WINDOWS) {
      for (const group of ['route', 'tile'] as const) {
        for (const { q } of telemetryHealthQueries({ window, group })) {
          expect(TelemetryQueryParser.parse(q), q).toMatchObject({ ok: true });
        }
      }
    }
  });

  it('describes bounded actions and reads project schema @action:telemetry-app.schema', async () => {
    const f = fixture();
    const response = await service.fetch(new Request('https://shop.projects.test/', { headers: { 'x-mosetta-describe': '1' } }));
    const { actions } = await response.json();
    expect(actions).toHaveLength(8);
    for (const action of actions) {
      expect(action.capabilities).toEqual(['host.outbound']);
      expect(action.input.type).toBe('object');
      expect(action.input.properties).not.toHaveProperty('site');
    }
    const schema = await (await f.call('readSchema')).json();
    expect(schema).toMatchObject({ retention: { rawDays: 14, rollupDays: 180, rollupFields: ['route', 'name', 'stage'] }, mql: TELEMETRY_MQL_GUIDE });
  });

  it('forwards a batch once and prevents payload fields from selecting a foreign project @action:telemetry-app.query', async () => {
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

  it('returns grouped health, active alerts, symbolicated samples and chronological trace events @action:telemetry-app.health @action:telemetry-app.trace', async () => {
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
    ['readView', { view: 'alerts' }], ['changeView', { resource: 'alerts', method: 'DELETE', id: 'one' }],
  ] as const)('rejects invalid input, anonymous and foreign callers, preserves unavailable status for %s', async (action, input) => {
    const f = fixture();
    expect((await f.call(action, { ...input, site: 'victim' })).status).toBe(400);
    expect((await f.call(action, input, { anonymous: true })).status).toBe(401);
    expect((await f.call(action, input, { projectId: 'other' })).status).toBe(403);
    expect(f.fetch).not.toHaveBeenCalled();
    const disabled = await f.call(action, input, { disabled: true });
    expect(disabled.status).toBe(503);
    expect(await disabled.json()).toMatchObject({ error: { code: 'TELEMETRY_UNAVAILABLE' } });
  });

  it('manages validated dashboards @action:telemetry-app.save @action:telemetry-app.list', async () => {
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
      permission: '@mosetta/editor.telemetry.manage',
    });
    expect(await saved.json()).toMatchObject({ id: 'dashboard-1', slug: 'checkout', widgets: [{ ...widget, query: '| errors' }] });
    expect(await (await f.call('listDashboards', {}, { permission: 'content.read' })).json()).toEqual({ dashboards: [{ slug: 'checkout' }] });
  });

  it('scopes Workbench requests and preserves conditional writes @action:telemetry-app.views @action:telemetry-app.change', async () => {
    const f = fixture();
    const deletion = { resource: 'alerts', id: 'one', method: 'DELETE' };
    expect((await f.call('changeView', { ...deletion, id: '../schema' })).status).toBe(400);
    expect((await f.call('changeView', deletion, { permission: 'content.read' })).status).toBe(403);
    expect((await f.call('readView', { view: 'alerts' })).status).toBe(200);
    expect((await f.call('readView', { view: 'pipeline', q: 'a/b' })).status).toBe(200);
    expect((await f.call('changeView', deletion)).status).toBe(200);
    const created = await f.call('changeView', { resource: 'dashboards', method: 'POST', value: { title: 'A', slug: 'a', widgets: [] } });
    expect(created.status).toBe(200);
    expect(f.fetch.mock.calls.at(-1)?.[0].headers.get('if-none-match')).toBe('*');
  });
});
