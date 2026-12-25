// @vitest-environment jsdom
import { PREVIEW_PROJECT_INFO, type IProjectInfo } from '../tiles/workbench/projectInfo';
import { TelemetryWorkspace } from '../tiles/telemetryWorkspace/telemetryWorkspace';
import { datasetCsv } from '../tiles/telemetryWorkspace/datasetView';
import { DI_CONTAINER_TOKEN, DiContainer, GlobalScope } from '@mosetta/di';
import { ProvideDi, ProvideDiScope, ProvideNode, nodeStatesOf } from '@mosetta/react/internal';
import { ROUTER_TOKEN } from '@mosetta/runtime/client';
import type { ITelemetryEvent } from '../server/src/types';
import type { ITelemetryMqlBatchItem, TTelemetryDataset } from '../server/src/query';
import { TelemetryQueryParser } from '../server/src/query';
import type { ITelemetryDashboard, ITelemetryDashboardWidget } from '../server/src/management';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ENDPOINT = '/api/server-action/@mosetta/telemetry@0.1.1/telemetryWorkspace/server';
const PROJECT: IProjectInfo = {
  ...PREVIEW_PROJECT_INFO,
  may: [{ projectId: 'site', permission: 'content.edit', scopeId: '*' }],
};
const meta = { source: 'raw', from: '2026-12-12T10:00:00Z', to: '2026-12-12T11:00:00Z', warnings: [] } as const;
const COUNT = { key: 'count', label: 'Count', role: 'metric' } as const;
const ROUTE = { key: 'route', label: 'Route', role: 'group' } as const;
const event: ITelemetryEvent = {
  ts: meta.to, projectId: 'site', traceId: '', visitorHash: 'visitor-demo', kind: 'error', level: 'error',
  name: 'client.error', stage: 'client', host: 'preview.mosetta.dev', route: '/pricing', pageId: 'pricing',
  path: '/pricing', tileBrand: '@scope/palette', tileName: 'tile', tileVersion: '1.2.3', tileSide: 'component',
  nodeId: 'pricing-node', statusCode: 500, durationMs: 25, errorFingerprint: 'error-hash', message: 'Test failure',
  attrs: { stack: 'raw stack' }, symbolicated: { status: 'ok', resolvedStack: 'mapped stack' },
};
const eventDataset: TTelemetryDataset = {
  kind: 'events', columns: [ROUTE], rows: [event], hasMore: false, totalEvents: 1, query: '', meta,
};
const kpi: TTelemetryDataset = {
  kind: 'kpi', columns: [COUNT], rows: [{ count: 6, prev: { count: 3 }, delta: { count: 3 }, deltaPct: { count: 100 } }],
  query: '', totalEvents: 6, meta,
};
const table: TTelemetryDataset = {
  kind: 'table', columns: [ROUTE, COUNT], rows: [{ route: '/pricing', count: 6 }, { route: '/', count: 1 }],
  query: '', totalEvents: 6, meta,
};
const timeseries: TTelemetryDataset = {
  kind: 'timeseries', columns: [{ key: '_bucket', label: 'Time', role: 'time' }, COUNT],
  rows: [{ _bucket: meta.from, count: 3 }, { _bucket: meta.to, count: 6 }],
  query: '', totalEvents: 9, meta,
};
const funnel: TTelemetryDataset = {
  kind: 'funnel', columns: [{ key: 'data.variant', label: 'Variant', role: 'group' }, COUNT],
  rows: [
    { step: 1, 'data.variant': 'A', label: 'Page view', count: 6, conversionFromFirstPct: 100, conversionFromPreviousPct: 100 },
    { step: 2, 'data.variant': 'A', label: 'Sign up', count: 3, conversionFromFirstPct: 50, conversionFromPreviousPct: 50 },
  ],
  query: '', totalEvents: 9, meta,
};

let mounted: { host: HTMLDivElement; root: Root } | undefined;

function mount(where: string, project = PROJECT) {
  const di = new DiContainer();
  di.registerValueOfToken(DI_CONTAINER_TOKEN, di);
  nodeStatesOf(di).set('telemetry', {
    node: { id: 'telemetry', reference: '@mosetta/telemetry@0.1.1/telemetryWorkspace', settings: {}, children: [] },
    children: [], ssrRendered: false,
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted = { host, root };
  const place = (href: string): void => {
    const url = new URL(href, window.location.href);
    window.history.replaceState(null, '', url.href);
    root.render(createElement(ProvideDi, { di },
      createElement(ProvideDiScope, { scope: GlobalScope.singleton() },
        createElement(ProvideNode, { value: { id: 'telemetry' } }, createElement(TelemetryWorkspace, {
          project, location: { base: '/workbench', scopeId: 'common' },
          search: url.searchParams,
        })))));
  };
  const nav = vi.fn((href: string): Promise<boolean> => {
    place(href);
    return Promise.resolve(true);
  });
  const routerSnapshot = { pending: false, href: where };
  di.registerValueOfToken(ROUTER_TOKEN, {
    active: true, navigate: nav, snapshot: () => routerSnapshot, subscribe: () => () => undefined,
  } as never);
  act(() => place(where));
  return { host, nav };
}

afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.host.remove();
    mounted = undefined;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const scenario = (handler: (path: string, init?: RequestInit) => Response) => {
  const fetchMock = vi.fn((input: string, init?: RequestInit) => Promise.resolve(handler(input, init)));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

function bodyText(init?: RequestInit): string {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body');
  return init.body;
}

function answerBatch(init: RequestInit | undefined, make: (query: ITelemetryMqlBatchItem) => TTelemetryDataset): Response {
  expect(init?.method).toBe('POST');
  const body = JSON.parse(bodyText(init)) as { queries: ITelemetryMqlBatchItem[] };
  return Response.json({ results: body.queries.map((query) => ({ id: query.id, dataset: make(query) })) });
}

async function settle(): Promise<void> {
  await act(() => Promise.resolve());
}

const byId = <T extends HTMLElement = HTMLElement>(host: ParentNode, id: string): T => host.querySelector<T>(`[data-test-id="${id}"]`)!;
async function clickElement(node?: HTMLElement | null): Promise<void> {
  await act(async () => {
    node?.click();
    await Promise.resolve();
  });
}

async function click(host: ParentNode, id: string): Promise<void> {
  await clickElement(byId(host, id));
}


describe('Telemetry Workbench', () => {
  it('batches Health and loads the symbolic stack on demand @ui:workbench.telemetry-health.health-batch @ui:workbench.telemetry-workspace.views', async () => {
    const fetchMock = scenario((_url, init) => answerBatch(init, ({ id }) => id === 'summary' ? kpi : id === 'groups' ? table : id === 'errors'
      ? { ...table, rows: [{ error: 'error-hash', errors: 6 }] } : eventDataset));
    const { host } = mount('/workbench/telemetry');
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`${ENDPOINT}/query`);
    expect(JSON.parse(bodyText(fetchMock.mock.calls[0][1])).queries.map(({ id }: ITelemetryMqlBatchItem) => id))
      .toEqual(['summary', 'groups', 'errors']);
    expect(host.textContent).toContain('+100% vs previous');
    for (const view of ['explorer', 'alerts', 'dashboards']) {
      expect(byId(host, 'telemetry-nav-' + view).getAttribute('href')).toBe('/workbench/telemetry?view=' + view);
    }

    await click(host, 'telemetry-health-error-expand');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(byId(host, 'telemetry-stack-pre').textContent).toBe('mapped stack');
    expect(byId<HTMLAnchorElement>(host, 'telemetry-open-canvas').getAttribute('href')).toBe('/workbench/pages/pricing?rev=2&node=pricing-node');
  });

  it('renders, sorts, switches and exports an Explorer dataset @ui:workbench.telemetry-explorer.query-dataset', async () => {
    const fetchMock = scenario((path, init) => path.endsWith('/readSchema')
      ? Response.json({ events: [], groups: [], schemaHash: 'preview' }) : answerBatch(init, () => timeseries));
    const { host } = mount('/workbench/telemetry?view=explorer&viz=table&q=%7C+stats+count+by+time%285m%29');
    await settle();
    expect(byId(host, 'telemetry-dataset-table')).not.toBeNull();
    await clickElement(host.querySelectorAll<HTMLButtonElement>('.tel-workspace__sort')[1]);
    expect(host.querySelector('th[aria-sort="ascending"]')?.textContent).toContain('Count');
    await click(host, 'telemetry-explorer-visualization');
    await clickElement([...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.trim() === 'Chart'));
    expect(byId(host, 'telemetry-dataset-timeseries')).not.toBeNull();
    expect(byId(host, 'telemetry-export-csv')).not.toBeNull();
    expect(byId(host, 'telemetry-export-json')).not.toBeNull();
    expect(datasetCsv([ROUTE, COUNT], [{ route: '=safeCsv', ...kpi.rows[0] }])).toContain('"' + '\'=safeCsv' + '","6","3","3","100"');
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/query'))).toHaveLength(1);
  });

  it('opens listPages timings from a request and keeps the original Explorer query intact', async () => {
    const traceId = 'trace-1';
    const traceColumn = { key: 'traceId', label: 'Trace', role: 'group' } as const;
    const phase = { ...event, stage: 'action' as const, traceId, name: 'workbench.action.phase' };
    const end = { ...phase, name: 'workbench.action.end', durationMs: 100, attrs: { actionName: 'listPages' } };
    const queries: string[] = [];
    scenario((path, init) => path.endsWith('/readSchema')
      ? Response.json({ events: [], groups: [], schemaHash: 'preview' }) : answerBatch(init, ({ id, q }) => {
        expect(TelemetryQueryParser.parse(q).ok).toBe(true);
        queries.push(q);
        if (id === 'timings') return {
          ...eventDataset,
          hasMore: true,
          rows: [
            { ...phase, attrs: { phase: 'runner.render' } },
            { ...phase, attrs: { phase: 'read.sql.pages', offsetMs: 12, sql: 'sensitive query', user: 'sensitive id' } },
            { ...phase, attrs: { phase: 'editor.read', offsetMs: 8 }, durationMs: 50 },
            { ...phase, attrs: { phase: 'bind.sql.lookup', offsetMs: 1 }, durationMs: 0 },
            { ...phase, attrs: { phase: 'SELECT * FROM pages' } },
            { ...phase, traceId: 'another', attrs: { phase: 'unrelated' } },
            end,
          ],
        };
        return q.includes('workbench.action.end') ? { ...eventDataset, columns: [traceColumn], rows: [end] } : table;
      }));
    const { host } = mount('/workbench/telemetry?view=explorer');
    await settle();
    const selectPreset = async (label: string): Promise<void> => {
      await click(host, 'telemetry-explorer-presets');
      await clickElement([...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent?.trim() === label));
    };
    await selectPreset('Application checkpoints');
    expect(queries.at(-1)).toContain('stage=action and event=action.phase');
    await selectPreset('listPages phase latency');
    expect(queries.at(-1)).toContain('event=workbench.action.phase and attrs.actionName="listPages" | stats count, p50(duration), p95(duration), max(duration) by attrs.phase');
    await selectPreset('listPages requests');
    expect(queries.at(-1)).toContain('event=workbench.action.end');
    const previousUrl = window.location.href;
    expect(queries.filter(q => q.includes('traceId='))).toHaveLength(0);
    await click(host, 'telemetry-open-timings');
    expect(window.location.href).toBe(previousUrl);
    expect(queries.at(-1)).toBe('last=14d traceId="trace-1" | limit 200');
    const timings = byId(host, 'telemetry-trace-timings');
    const rows = timings.querySelectorAll('tbody tr');
    expect([...rows].map(row => row.querySelector('[data-test-id="telemetry-waterfall-label"]')?.textContent)).toEqual([
      'Workbench action', 'bind.sql.lookup', 'editor.read', 'read.sql.pages', 'runner.render',
    ]);
    expect(rows[1].textContent).toContain('0\u00A0ms');
    expect(rows[3].textContent).toContain('+12\u00A0ms');
    expect(rows[3].querySelector('rect.tel-wf__bar')?.getAttribute('width')).toBe('25%');
    expect(rows[3].getAttribute('data-layer')).toBe('sql');
    expect(rows[3].getAttribute('data-depth')).toBe('2');
    expect(rows[4].textContent).toContain('—');
    expect(rows[4].querySelector('svg.tel-wf__svg')).toBeNull();
    expect(timings.textContent).not.toMatch(/sensitive|SELECT|raw stack|Test failure|unrelated/);
    expect(host.textContent).toContain('latest 200 events');

    // Collapsing editor.read hides its nested SQL child read.sql.pages.
    await clickElement(rows[2].querySelector<HTMLButtonElement>('[data-test-id="telemetry-waterfall-toggle"]'));
    expect(timings.querySelectorAll('tbody tr')).toHaveLength(4);
    await click(host, 'telemetry-waterfall-expand-all');
    expect(timings.querySelectorAll('tbody tr')).toHaveLength(5);

    // Clicking a span opens the Span Inspector with safe attributes and CLI command, without leaking sensitive fields.
    await clickElement(timings.querySelectorAll<HTMLTableRowElement>('tbody tr')[3]);
    const inspector = byId(host, 'telemetry-span-inspector');
    expect(inspector).not.toBeNull();
    expect(inspector.textContent).toContain('read.sql.pages');
    expect(inspector.textContent).toContain('mosetta logs --trace trace-1');
    expect(inspector.textContent).not.toMatch(/sensitive|SELECT|raw stack/);
  });

  it('looks up a pasted trace ID safely, renders Waterfall 2.0 offsets and opens span details', async () => {
    const queries: string[] = [];
    scenario((path, init) => path.endsWith('/readSchema')
      ? Response.json({ events: [], groups: [], schemaHash: 'preview' }) : answerBatch(init, ({ id, q }) => {
        if (id !== 'timings') return table;
        queries.push(q);
        const sample = { ...event, traceId: 'abc-123', stage: 'ssr' as const };
        return { ...eventDataset, rows: [
          { ...sample, name: 'runner.phase', attrs: { phase: 'render', offsetMs: 30 } },
          { ...sample, name: 'action.phase', stage: 'action', durationMs: 7, attrs: { phase: 'catalog.read', offsetMs: 11, sql: 'sensitive' } },
          { ...sample, name: 'ssr.render', durationMs: 110, attrs: { offsetMs: 0 } },
          { ...sample, name: 'request.end', stage: 'edge', durationMs: 120 },
        ] };
      }));
    const { host } = mount('/workbench/telemetry?view=explorer');
    await settle();
    await clickElement(host.querySelector('.tel-timings summary'));
    const enter = async (text: string): Promise<void> => {
      const input = host.querySelector<HTMLInputElement>('#telemetry-trace-id')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await click(host, 'telemetry-trace-inspect-btn');
    };
    await enter('invalid" or has:trace');
    expect(queries).toHaveLength(0);
    await enter('abc-123');
    expect(queries).toEqual(['last=14d traceId="abc-123" | limit 200']);
    const timings = byId(host, 'telemetry-trace-timings');
    expect(timings.textContent).toContain('Request+0\u00A0ms120\u00A0ms');
    expect(timings.textContent).toContain('ssr.render');
    expect(timings.textContent).toContain('+30\u00A0ms25\u00A0ms');
    expect(timings.textContent).toContain('app.catalog.read');
    expect(timings.textContent).toContain('+11\u00A0ms7\u00A0ms');
    expect(timings.textContent).not.toContain('sensitive');
    expect(byId(host, 'telemetry-waterfall-ruler').textContent).toContain('120\u00A0ms');
    await enter('absent');
    expect(host.textContent).toContain('No recorded timings');
    expect(byId(host, 'telemetry-trace-timings')).toBeNull();
  });

  it('browses recent slow traces without manual MQL and opens Trace Waterfall 2.0 on click @ui:workbench.telemetry-traces.waterfall-inspect', async () => {
    const queries: string[] = [];
    const slowSsr: ITelemetryEvent = {
      ...event,
      traceId: 'trace-slow-99',
      kind: 'event',
      level: 'info',
      name: 'request.end',
      stage: 'edge',
      route: '/pricing',
      statusCode: 200,
      durationMs: 420,
      ts: '2026-12-25T10:00:00.420Z',
      attrs: {},
    };
    const fastSsr: ITelemetryEvent = {
      ...slowSsr,
      traceId: 'trace-fast-1',
      route: '/',
      durationMs: 35,
      ts: '2026-12-25T10:01:00.035Z',
    };
    scenario((_path, init) => answerBatch(init, ({ id, q }) => {
      expect(TelemetryQueryParser.parse(q).ok).toBe(true);
      queries.push(q);
      if (id === 'recent-traces') {
        return { ...eventDataset, rows: [fastSsr, slowSsr] };
      }
      return {
        ...eventDataset,
        rows: [
          slowSsr,
          { ...slowSsr, name: 'ssr.render', stage: 'ssr', durationMs: 400, attrs: { offsetMs: 0 } },
          { ...slowSsr, name: 'runner.phase', stage: 'ssr', durationMs: 310, attrs: { phase: 'render', offsetMs: 90 } },
          { ...slowSsr, name: 'runner.phase', stage: 'ssr', durationMs: 25, attrs: { phase: 'epoch', offsetMs: 10 } },
        ],
      };
    }));
    const { host } = mount('/workbench/telemetry?view=traces');
    await settle();
    expect(byId(host, 'telemetry-traces-view')).not.toBeNull();
    const traceRows = host.querySelectorAll<HTMLTableRowElement>('[data-test-id="telemetry-recent-trace-row"]');
    expect(traceRows).toHaveLength(2);
    // Slowest trace appears first by default.
    expect(traceRows[0].getAttribute('data-trace-id')).toBe('trace-slow-99');

    await clickElement(traceRows[0]);
    await settle();
    const waterfall = byId(host, 'telemetry-trace-waterfall');
    expect(waterfall).not.toBeNull();
    expect(waterfall.getAttribute('data-trace-id')).toBe('trace-slow-99');
    expect(queries.some((q) => q.includes('traceId="trace-slow-99"'))).toBe(true);

    // Filter by runner layer via legend chip.
    const runnerChip = host.querySelector<HTMLButtonElement>('[data-test-id="telemetry-waterfall-layer-filter"][data-layer="runner"]');
    expect(runnerChip).not.toBeNull();
    await clickElement(runnerChip);
    expect(host.querySelectorAll('[data-test-id="telemetry-waterfall-row"]')).toHaveLength(1);
    await clickElement(runnerChip);
    expect(host.querySelectorAll('[data-test-id="telemetry-waterfall-row"]')).toHaveLength(4);
  });

  it('opens a dashboard with six widgets using one batch query @ui:workbench.telemetry-dashboards.widget-batch', async () => {
    const kinds = ['kpi', 'timeseries', 'table', 'funnel', 'kpi', 'table'] as const;
    const widgets: ITelemetryDashboardWidget[] = kinds.map((viz, index) => ({
      id: `widget-${index}`, title: `Widget ${index}`, viz, query: '| stats count',
    }));
    const saved: ITelemetryDashboard = { id: 'my-dashboard', slug: 'dashboard', title: 'Dashboard', description: '', widgets, updatedAtMs: 1 };
    const fixtures = new Map(widgets.map(({ id, viz }) => [id, { kpi, table, timeseries, funnel }[viz]]));
    const fetchMock = scenario((path, init) => path.endsWith('/listDashboards')
      ? Response.json({ dashboards: [saved] }) : answerBatch(init, ({ id }) => fixtures.get(id)!));
    const { host } = mount('/workbench/telemetry?view=dashboards');
    await settle();
    const card = byId(host, 'telemetry-dashboard-card');
    await clickElement(card.querySelector('a'));
    expect(byId(host, 'telemetry-dashboard-view')).not.toBeNull();
    expect(host.querySelectorAll('[data-test-id="telemetry-dashboard-widget"]')).toHaveLength(6);
    expect(byId(host, 'telemetry-dataset-kpi')).not.toBeNull();
    expect(byId(host, 'telemetry-dataset-timeseries')).not.toBeNull();
    expect(byId(host, 'telemetry-dataset-table')).not.toBeNull();
    expect(byId(host, 'telemetry-dataset-funnel').textContent).toContain('Variant A');
    expect(byId(host, 'telemetry-dataset-funnel').textContent).toContain('50% of previous step');
    for (const viz of new Set(kinds)) {
      expect(host.querySelector(`[data-widget-view="${viz}"] svg`)).not.toBeNull();
    }
    expect(byId(host, 'telemetry-kpi-comparison').getAttribute('aria-label')).toBe('Previous 3, current 6');
    expect(byId(host, 'telemetry-table-magnitude').lastElementChild?.getAttribute('width')).toBe('100');
    const requests = fetchMock.mock.calls.filter(([path]) => path.endsWith('/query'));
    expect(requests).toHaveLength(1);
    const queries = (JSON.parse(bodyText(requests[0][1])) as { queries: ITelemetryMqlBatchItem[] }).queries;
    expect(queries.map(({ id }) => id)).toEqual(widgets.map(({ id }) => id));
    expect(new Set(queries.map(({ from, to }) => [from, to].join('/'))).size).toBe(1);
  });

  it('previews and saves an Explorer rule @ui:workbench.telemetry-alerts.rules-and-preview', async () => {
    const saved: Record<string, unknown>[] = [];
    scenario((path, init) => {
      if (path.endsWith('/query')) return answerBatch(init, () => kpi);
      if (JSON.parse(bodyText(init)).view === 'alerts/active') return Response.json({ alerts: [] });
      if (path.endsWith('/readView')) return Response.json({ alerts: saved });
      const rule = { ...JSON.parse(bodyText(init)).value, id: 'saved' };
      saved.push(rule);
      return Response.json(rule, { status: 201 });
    });
    const { host } = mount('/workbench/telemetry?view=alerts&alert=new&q=%7C+stats+count');
    await settle();
    expect(byId<HTMLInputElement>(host, 'telemetry-alert-query').value).toBe('| stats count');
    await click(host, 'telemetry-alert-preview');
    expect(byId(host, 'telemetry-alert-preview-result').textContent).toContain('Would trigger on 1');
    const input = byId<HTMLInputElement>(host, 'telemetry-alert-name');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Review failures');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(host, 'telemetry-alert-save');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: 'Review failures', metric: 'count', query: '| stats count' });
    expect(byId(host, 'telemetry-alert-rule').textContent).toContain('Review failures');
  });
});
