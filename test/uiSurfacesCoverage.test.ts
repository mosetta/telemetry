// @vitest-environment jsdom
import { act, createElement, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DI_CONTAINER_TOKEN, DiContainer, GlobalScope } from '@mosetta/di';
import { nodeStatesOf, ProvideDi, ProvideDiScope, ProvideNode } from '@mosetta/react/internal';
import { EXTENSION_CONTEXT_TOKEN, PAGE_MANAGER_TOKEN, ROUTER_TOKEN } from '@mosetta/runtime/client';
import type { IAggregateResult, IPipelineResult, ITelemetryEvent } from '../server/src/types';
import type { IProjectTelemetryCatalog } from '../server/src/schema';
import { telemetryStateStore } from '../src/telemetry/telemetryState';
import alertBanner from '../tiles/alertBanner/alertBanner.component';
import telemetryLink from '../tiles/telemetryLink/telemetryLink.component';
import workspace from '../tiles/telemetryWorkspace/telemetryWorkspace.component';
import telemetryCatalogTile from '../tiles/telemetryCatalog/telemetryCatalog.component';
import telemetryEventsTile from '../tiles/telemetryEvents/telemetryEvents.component';
import telemetryKpisTile from '../tiles/telemetryKpis/telemetryKpis.component';
import telemetryMetricsTile from '../tiles/telemetryMetrics/telemetryMetrics.component';
import telemetryPipelineTile from '../tiles/telemetryPipeline/telemetryPipeline.component';
import telemetryQueryBarTile from '../tiles/telemetryQueryBar/telemetryQueryBar.component';
import { PROJECT_INFO_PATH, ProjectInfoStore } from '../tiles/workbench/projectInfo';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

interface IMountedHarness {
  readonly container: HTMLDivElement;
  readonly root: Root;
  readonly navigate: ReturnType<typeof vi.fn>;
  unmount: () => Promise<void>;
}

const activeHarnesses: IMountedHarness[] = [];

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function mountTile(
  Component: ComponentType,
  options: {
    readonly settings?: Record<string, unknown>;
    readonly error?: Error;
    readonly nodeId?: string;
    readonly extension?: { tile: string; context: unknown };
  } = {},
): IMountedHarness {
  const di = new DiContainer();
  if (!di.hasByToken(DI_CONTAINER_TOKEN, GlobalScope.singleton())) {
    di.registerValueOfToken(DI_CONTAINER_TOKEN, di);
  }
  const currentPage = {
    id: 'workbench-telemetry',
    reference: 'test@1.0.0/root',
    children: [],
    route: {
      path: window.location.pathname,
      pattern: '/workbench/telemetry',
      search: Object.fromEntries(new URLSearchParams(window.location.search)),
      params: {},
      query: {},
    },
  };
  di.registerValueOfToken(PAGE_MANAGER_TOKEN, {
    getCurrentPage: () => currentPage,
    subscribe: () => () => undefined,
  } as never);
  const navigate = vi.fn(() => Promise.resolve(true));
  const routerSnapshot = { pending: false, href: window.location.pathname };
  di.registerValueOfToken(ROUTER_TOKEN, {
    active: true,
    navigate,
    prefetch: vi.fn(),
    href: (p: string) => p,
    snapshot: () => routerSnapshot,
    subscribe: () => () => undefined,
  } as never);

  if (options.extension) di.registerValueOfToken(EXTENSION_CONTEXT_TOKEN, {
    snapshot: () => options.extension?.context, subscribe: () => () => undefined,
  });
  const nodeId = options.nodeId ?? 'test-node';
  nodeStatesOf(di).set(nodeId, {
    node: {
      id: nodeId,
      reference: '@mosetta/telemetry@0.1.0/' + (options.extension?.tile ?? 'telemetryWorkspace'),
      settings: options.settings ?? {},
      children: [],
    },
    ssrRendered: false,
    children: [],
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      createElement(
        ProvideDi,
        { di },
        createElement(
          ProvideDiScope,
          { scope: GlobalScope.singleton() },
          createElement(
            ProvideNode,
            { value: { id: nodeId, error: options.error } },
            createElement(Component),
          ),
        ),
      ),
    );
  });

  const harness: IMountedHarness = {
    container,
    root,
    navigate,
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
      return Promise.resolve();
    },
  };
  activeHarnesses.push(harness);
  return harness;
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function stubProjectFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  signedIn = true,
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === PROJECT_INFO_PATH || url.endsWith(PROJECT_INFO_PATH)) {
      return Response.json({
        host: 'shop.mosetta.dev',
        publicOrigin: 'https://shop.mosetta.dev',
        pages: [],
        signedIn: signedIn ? { via: 'oidc', login: 'user' } : null,
        may: signedIn ? [{ projectId: 'site', permission: '*', scopeId: '*' }] : [],
        authOrigin: null,
        platformOrigin: null,
        disabledDistributions: [],
        capabilities: {},
        icon: null,
      });
    }
    return handler(url, init);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  ProjectInfoStore.reset();
  localStorage.clear();
  window.history.replaceState(null, '', '/workbench/telemetry');
});

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const harness = activeHarnesses.pop();
    if (harness) await harness.unmount();
  }
  ProjectInfoStore.reset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('UI surfaces coverage (jsdom)', () => {
  it('shows only critical alerts in the Home slot and refreshes after a one-hour mute', async () => {
    let muted = false;
    const alert = { rule: { id: 'errors', name: 'Checkout errors', severity: 'critical', window: '1h' }, value: 8, query: 'level=error' };
    const warning = { ...alert, rule: { ...alert.rule, id: 'slow', name: 'Slow page', severity: 'warn' } };
    const requests: string[] = [];
    stubProjectFetch((url, init) => {
      requests.push(url);
      const input = JSON.parse(String(init?.body));
      if (url.endsWith('/changeView')) {
        expect(input).toMatchObject({ resource: 'alerts', method: 'PATCH', id: 'errors' });
        expect(input.value.mutedUntilMs).toBeGreaterThan(Date.now() + 3599000);
        muted = true;
        return Response.json(alert.rule);
      }
      expect(input).toEqual({ view: 'alerts/active' });
      return Response.json({ alerts: muted ? [warning] : [warning, alert] });
    });
    const harness = mountTile(alertBanner.Component, {
      extension: { tile: 'alertBanner', context: { base: '/workbench', host: 'shop', signedIn: true } },
    });
    await flushMicrotasks();
    expect(harness.container.textContent).toContain('Checkout errors');
    expect(harness.container.textContent).not.toContain('Slow page');
    expect(harness.container.querySelector('a')?.href).toContain('/workbench/telemetry?q=level%3Derror');
    act(() => harness.container.querySelector<HTMLButtonElement>('[data-test-id="telemetry-alert-banner-mute"]')?.click());
    await flushMicrotasks();
    expect(harness.container.querySelector('[data-test-id="telemetry-alert-banner"]')).toBeNull();
    expect(requests).toEqual(['readView', 'changeView', 'readView'].map((name) =>
      '/api/server-action/@mosetta/telemetry@0.1.0/telemetryWorkspace/server/' + name));
  });

  it('mounts the navigation guest only for an installed managed route', async () => {
    const context = { base: '/workbench', signedIn: true, scopeId: 'common', pages: [{ pattern: '/workbench/telemetry' }] };
    const nav = mountTile(telemetryLink.Component, { extension: { tile: 'telemetryLink', context } });
    expect(nav.container.querySelector('a')?.getAttribute('href')).toBe('/workbench/telemetry');
    const missing = mountTile(telemetryLink.Component, { extension: { tile: 'telemetryLink', context: { ...context, pages: [] } } });
    expect(missing.container.querySelector('a')).toBeNull();
    const standalone = mountTile(alertBanner.Component);
    expect(standalone.container.textContent).toBe('');
  });

  it.each([
    ['health', ['query']], ['explorer', ['query', 'readSchema']],
    ['alerts', ['readView', 'readView']], ['dashboards', ['listDashboards']],
  ] as const)('uses the installed server facet for the %s page', async (view, actions) => {
    window.history.replaceState(null, '', '/workbench/telemetry?view=' + view);
    const requests: string[] = [];
    stubProjectFetch((url, init) => {
      requests.push(url);
      const input = JSON.parse(String(init?.body));
      if (url.endsWith('/readSchema')) return Response.json({ events: [], groups: [], schemaHash: 'test' });
      if (url.endsWith('/listDashboards')) return Response.json({ dashboards: [] });
      if (url.endsWith('/readView')) return Response.json({ alerts: [] });
      return Response.json({ results: input.queries.map(({ id }: { id: string }) => ({
        id, dataset: { kind: 'table', rows: [], columns: [], meta: { warnings: [] }, totalEvents: 0 },
      })) });
    });
    const harness = mountTile(workspace.Component);
    await flushMicrotasks(10);
    expect(harness.container.querySelector('[data-telemetry-view="' + view + '"]')).not.toBeNull();
    expect(harness.container.querySelector('.tel-error')).toBeNull();
    const prefix = '/api/server-action/@mosetta/telemetry@0.1.0/telemetryWorkspace/server/';
    expect(requests.sort()).toEqual(actions.map((action) => prefix + action).sort());
  });

  it('@ui:workbench.telemetry-catalog.browse-and-filter loads palette and host event groups, filters by search text, and surfaces fetch errors', async () => {
    const catalogPayload: IProjectTelemetryCatalog = {
      schemaHash: 'h9f2a',
      events: [
        {
          name: 'checkout.started',
          stage: 'client',
          description: 'Visitor entered checkout',
          fields: { currency: { type: 'enum', values: ['USD', 'EUR'] } },
        },
        {
          name: 'request.end',
          stage: 'edge',
          description: 'Edge response finished',
          fields: { duration: { type: 'number', unit: 'ms' } },
        },
      ],
      groups: [
        {
          source: 'palette',
          brand: 'shop',
          tileName: 'checkout',
          version: '2.1.0',
          events: [
            {
              name: 'checkout.started',
              stage: 'client',
              description: 'Visitor entered checkout',
              fields: { currency: { type: 'enum', values: ['USD', 'EUR'] } },
            },
          ],
        },
        {
          source: 'host',
          brand: 'mosetta-host',
          events: [
            {
              name: 'request.end',
              stage: 'edge',
              description: 'Edge response finished',
              fields: { duration: { type: 'number', unit: 'ms' } },
            },
          ],
        },
      ],
    };

    let shouldFail = false;
    stubProjectFetch((url) => {
      if (url.endsWith('/readSchema')) {
        if (shouldFail) return new Response('Schema unavailable', { status: 503 });
        return Response.json(catalogPayload);
      }
      return new Response('Not found', { status: 404 });
    });

    const harness = mountTile(telemetryCatalogTile.Component);
    await flushMicrotasks();

    expect(harness.container.querySelector('[data-test-id="telemetry-catalog"]')).not.toBeNull();
    expect(harness.container.textContent).toContain('2 total events\u00A0· 1 from connected palettes\u00A0· schema #h9f2a');
    expect(harness.container.querySelector('[data-test-id="telemetry-catalog-palettes"]')?.textContent).toContain('checkout.started');
    expect(harness.container.querySelector('[data-test-id="telemetry-catalog-host"]')?.textContent).toContain('request.end');

    const filterInput = harness.container.querySelector<HTMLInputElement>('[data-test-id="telemetry-catalog-filter"]');
    expect(filterInput).not.toBeNull();

    act(() => {
      if (filterInput) setInputValue(filterInput, 'checkout');
    });
    expect(harness.container.querySelector('[data-test-id="telemetry-catalog-palettes"]')?.textContent).toContain('checkout.started');
    expect(harness.container.querySelector('[data-test-id="telemetry-catalog-host"]')?.textContent).toContain('No built-in host events match the filter.');

    act(() => {
      if (filterInput) setInputValue(filterInput, 'nonexistent-event');
    });
    expect(harness.container.querySelector('[data-test-id="telemetry-catalog-palettes"]')?.textContent).toContain('No connected palette events match the filter.');

    shouldFail = true;
    act(() => {
      telemetryStateStore.refresh();
    });
    await flushMicrotasks();
    expect(harness.container.querySelector('.tel-error')?.textContent).toContain('Schema unavailable');
  });

  it('@ui:workbench.telemetry-events.table-and-live-tail loads rows, expands details, appends filters, toggles live refresh, and surfaces errors', async () => {
    const sampleEvent: ITelemetryEvent = {
      ts: '2026-06-10T10:15:30.123Z',
      stage: 'edge',
      kind: 'event',
      level: 'info',
      name: 'request.end',
      route: '/pricing',
      path: '/pricing',
      tileName: 'pricingCard',
      tileSide: 'component',
      durationMs: 42,
      statusCode: 200,
      traceId: 'trace-1234567890abcdef',
      message: 'Served pricing',
      attrs: { region: 'iad' },
    };

    const incomingEvent: ITelemetryEvent = {
      ...sampleEvent,
      ts: '2026-06-10T10:15:35.000Z',
      name: 'checkout.click',
      stage: 'client',
      route: '/checkout',
      message: 'Live click',
    };

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let items = [sampleEvent];
    let failQuery = false;
    stubProjectFetch((url) => {
      if (url.includes('/query')) {
        if (failQuery) return new Response('Query failed', { status: 500 });
        return Response.json({ kind: 'events', rows: items, totalEvents: items.length, hasMore: false });
      }
      return new Response('Not found', { status: 404 });
    });

    const harness = mountTile(telemetryEventsTile.Component, {
      settings: { query: '', limit: 150, showLiveTail: true },
    });
    await flushMicrotasks();

    expect(harness.container.textContent).toContain('Showing 1 of 1 events');
    const row = harness.container.querySelector<HTMLTableRowElement>('tr.tel-row');
    expect(row).not.toBeNull();

    // Expand row details
    act(() => {
      row?.click();
    });
    expect(harness.container.querySelectorAll('tbody tr').length).toBe(2);

    // Click event name chip to append filter to URL state
    const eventChip = Array.from(harness.container.querySelectorAll<HTMLButtonElement>('button.tel-chip'))
      .find((b) => b.textContent === 'request.end');
    act(() => {
      eventChip?.click();
    });
    await flushMicrotasks();
    expect(telemetryStateStore.readUrlState().q).toContain('event=request.end');

    // Live updates use the same action and delegated identity as a manual refresh.
    const liveBtn = harness.container.querySelector<HTMLButtonElement>('[data-test-id="telemetry-live-toggle"]');
    expect(liveBtn?.textContent).toBe('Live Tail');
    act(() => {
      liveBtn?.click();
    });
    expect(liveBtn?.textContent).toBe('Live Tail: ON');
    items = [incomingEvent, sampleEvent];
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await flushMicrotasks();
    expect(harness.container.textContent).toContain('Showing 2 of 2 events');
    expect(harness.container.textContent).toContain('checkout.click');

    // Toggle Live Tail off stops refreshes
    act(() => {
      liveBtn?.click();
    });
    items = [];
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(harness.container.textContent).toContain('Showing 2 of 2 events');
    vi.useRealTimers();
    expect(liveBtn?.textContent).toBe('Live Tail');

    // Error state
    failQuery = true;
    act(() => {
      telemetryStateStore.refresh();
    });
    await flushMicrotasks();
    expect(harness.container.querySelector('.tel-error')?.textContent).toContain('Query failed');
  });

  it('@ui:workbench.telemetry-kpis.summary-and-error-state displays traces, visitors, events, and highlighted error count, and shows fetch errors', async () => {
    let failPipeline = false;
    stubProjectFetch((url) => {
      if (url.endsWith('/readView')) {
        if (failPipeline) return new Response('Unavailable', { status: 502 });
        const payload: IPipelineResult = {
          rootTraces: 42,
          rootVisitors: 17,
          totalEvents: 310,
          totalErrors: 3,
          routes: ['/'],
          nodes: [],
          edges: [],
        };
        return Response.json(payload);
      }
      return new Response('Not found', { status: 404 });
    });

    const harness = mountTile(telemetryKpisTile.Component, { settings: { query: '' } });
    await flushMicrotasks();

    const values = Array.from(harness.container.querySelectorAll('.tel-kpi__value')).map((el) => el.textContent);
    expect(values).toEqual(['42', '17', '310', '3']);
    expect(harness.container.querySelector('.tel-kpi__value--error')?.textContent).toBe('3');

    failPipeline = true;
    act(() => {
      telemetryStateStore.refresh();
    });
    await flushMicrotasks();
    expect(harness.container.querySelector('.tel-error')?.textContent).toContain('Unavailable');
  });

  it('@ui:workbench.telemetry-metrics.presets-and-visualizations switches presets, renders table/timeseries/scalar results with drill-down, and surfaces errors', async () => {
    const tableResult: IAggregateResult = {
      kind: 'table',
      totalEvents: 120,
      columns: [
        { key: 'route', label: 'route', role: 'group' },
        { key: 'count', label: 'count', role: 'metric' },
      ],
      rows: [
        { route: '/home', count: 80 },
        { route: '/about', count: 40 },
      ],
    };

    const timeseriesResult: IAggregateResult = {
      kind: 'timeseries',
      totalEvents: 60,
      columns: [
        { key: '_bucket', label: 'time', role: 'group' },
        { key: 'count', label: 'count', role: 'metric' },
      ],
      rows: [
        { _bucket: '2026-06-10T10:00:00.000Z', count: 25 },
        { _bucket: '2026-06-10T10:05:00.000Z', count: 35 },
      ],
    };

    const scalarResult: IAggregateResult = {
      kind: 'scalar',
      totalEvents: 15,
      columns: [{ key: 'count', label: 'count', role: 'metric' }],
      rows: [{ count: 15 }],
    };

    let mode: 'table' | 'timeseries' | 'scalar' | 'error' = 'table';
    stubProjectFetch((url) => {
      if (url.endsWith('/query')) {
        if (mode === 'error') return new Response('Bad aggregate', { status: 400 });
        if (mode === 'timeseries') return Response.json(timeseriesResult);
        if (mode === 'scalar') return Response.json({ ...scalarResult, kind: 'kpi' });
        return Response.json(tableResult);
      }
      return new Response('Not found', { status: 404 });
    });

    const harness = mountTile(telemetryMetricsTile.Component, {
      settings: { query: '', showPresets: true },
    });
    await flushMicrotasks();

    expect(harness.container.querySelector('[data-test-id="telemetry-metrics-bars"]')).not.toBeNull();
    expect(harness.container.textContent).toContain('120 matched events\u00A0· 2 rows');

    // Drill down by clicking a bar row
    const barButton = harness.container.querySelector<HTMLElement>('[data-test-id="telemetry-metrics-bars"] button, [data-test-id="telemetry-metrics-bars"] .tel-bar-row');
    expect(barButton).not.toBeNull();
    act(() => {
      barButton?.click();
    });
    expect(harness.navigate).toHaveBeenCalledWith(expect.stringContaining('/telemetry/events'), expect.any(Object));

    // Switch preset -> timeseries
    mode = 'timeseries';
    const tsPreset = Array.from(harness.container.querySelectorAll<HTMLButtonElement>('.tel-presets button'))
      .find((b) => b.textContent === 'Traffic over time (5m)');
    act(() => {
      tsPreset?.click();
    });
    await flushMicrotasks();
    expect(harness.container.querySelector('[data-test-id="telemetry-metrics-timeseries"]')).not.toBeNull();

    // Scalar result
    mode = 'scalar';
    act(() => {
      telemetryStateStore.refresh();
    });
    await flushMicrotasks();
    expect(harness.container.querySelector('[data-test-id="telemetry-metrics-scalar"]')).not.toBeNull();
    expect(harness.container.querySelector('[data-test-id="telemetry-metrics-scalar"]')?.textContent).toContain('15');

    // Error state
    mode = 'error';
    act(() => {
      telemetryStateStore.refresh();
    });
    await flushMicrotasks();
    expect(harness.container.querySelector('.tel-error')?.textContent).toContain('Bad aggregate');
  });

  it('@ui:workbench.telemetry-pipeline.stages-and-drilldown renders empty state, stage nodes, drills down to filtered events, and surfaces errors', async () => {
    const emptyPipeline: IPipelineResult = {
      rootTraces: 0,
      rootVisitors: 0,
      totalEvents: 0,
      totalErrors: 0,
      routes: [],
      nodes: [],
      edges: [],
    };

    const populatedPipeline: IPipelineResult = {
      rootTraces: 20,
      rootVisitors: 12,
      totalEvents: 40,
      totalErrors: 1,
      routes: ['/'],
      nodes: [
        {
          name: 'request.start',
          stage: 'edge',
          traces: 20,
          events: 20,
          errors: 0,
          shareOfRoot: 100,
          p50Ms: 5,
          p95Ms: 12,
        },
        {
          name: 'ssr.render',
          stage: 'ssr',
          traces: 18,
          events: 18,
          errors: 1,
          shareOfRoot: 90,
          p50Ms: 22,
          p95Ms: 64,
        },
      ],
      edges: [
        { from: 'request.start', to: 'ssr.render', traces: 18, errors: 1 },
      ],
    };

    let state: 'empty' | 'populated' | 'error' = 'empty';
    stubProjectFetch((url) => {
      if (url.endsWith('/readView')) {
        if (state === 'error') return new Response('Pipeline error', { status: 500 });
        return Response.json(state === 'empty' ? emptyPipeline : populatedPipeline);
      }
      return new Response('Not found', { status: 404 });
    });

    const harness = mountTile(telemetryPipelineTile.Component, {
      settings: { query: '', title: 'Route Pipeline' },
    });
    await flushMicrotasks();

    expect(harness.container.textContent).toContain('Route Pipeline');
    expect(harness.container.textContent).toContain('No traced events yet for the current query.');

    state = 'populated';
    act(() => {
      telemetryStateStore.refresh();
    });
    await flushMicrotasks();

    expect(harness.container.querySelector('[data-test-id="telemetry-pipeline-svg"]')).not.toBeNull();
    const ssrNode = harness.container.querySelector<SVGGElement>('[data-test-id="telemetry-node-ssr.render"]');
    expect(ssrNode).not.toBeNull();
    act(() => {
      ssrNode?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(harness.navigate).toHaveBeenCalledWith(expect.stringContaining('event%3Dssr.render'), expect.any(Object));

    state = 'error';
    act(() => {
      telemetryStateStore.refresh();
    });
    await flushMicrotasks();
    expect(harness.container.querySelector('.tel-error')?.textContent).toContain('Pipeline error');
  });

  it('@ui:workbench.telemetry-query-bar.query-and-recents shows unavailable notice when signed out, validates/submits queries, applies chips, pins period, and manages recents', async () => {
    // 1. Unavailable notice when signed out
    stubProjectFetch(() => new Response('Not found', { status: 404 }), false);
    const unavailable = mountTile(telemetryQueryBarTile.Component);
    await flushMicrotasks();
    expect(unavailable.container.querySelector('[data-test-id="telemetry-unavailable"]')).not.toBeNull();
    expect(unavailable.container.textContent).toContain('Sign in to inspect this project.');
    await unavailable.unmount();

    // 2. Active query bar when signed in
    ProjectInfoStore.reset();
    stubProjectFetch((url) => {
      if (url.endsWith('/readSchema')) {
        return Response.json({ schemaHash: 's1', events: [], groups: [] } satisfies IProjectTelemetryCatalog);
      }
      return new Response('Not found', { status: 404 });
    });

    const harness = mountTile(telemetryQueryBarTile.Component, {
      settings: { showNav: true, activeTab: 'events' },
    });
    await flushMicrotasks();

    expect(harness.container.querySelector('[data-test-id="telemetry-query-bar"]')).not.toBeNull();
    expect(harness.container.querySelector('[data-test-id="telemetry-nav-events"]')?.className).toContain('tel-nav__link--active');

    const input = harness.container.querySelector<HTMLInputElement>('[data-test-id="telemetry-query-input"]');
    const runBtn = harness.container.querySelector<HTMLButtonElement>('[data-test-id="telemetry-query-run"]');
    expect(input).not.toBeNull();
    expect(runBtn).not.toBeNull();

    // Invalid query disables Run and displays syntax error on blur
    act(() => {
      if (input) setInputValue(input, 'level="unterminated');
    });
    act(() => {
      input?.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    });
    expect(runBtn?.disabled).toBe(true);
    expect(harness.container.querySelector('[data-test-id="telemetry-query-error"]')).not.toBeNull();

    // Valid query enables Run, submits, and saves to Recents
    act(() => {
      if (input) setInputValue(input, 'level=error');
    });
    expect(runBtn?.disabled).toBe(false);

    const form = harness.container.querySelector<HTMLFormElement>('form.tel-bar');
    act(() => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushMicrotasks();
    expect(telemetryStateStore.readUrlState().q).toBe('level=error');

    // Pin period button replaces relative time with exact UTC range
    const periodBtn = harness.container.querySelector<HTMLButtonElement>('[data-test-id="telemetry-query-period"]');
    act(() => {
      periodBtn?.click();
    });
    await flushMicrotasks();
    expect(telemetryStateStore.readUrlState().q).toContain('ts>=');

    // Clear button resets query
    const clearBtn = harness.container.querySelector<HTMLButtonElement>('[data-test-id="telemetry-query-clear"]');
    expect(clearBtn).not.toBeNull();
    act(() => {
      clearBtn?.click();
    });
    await flushMicrotasks();
    expect(telemetryStateStore.readUrlState().q).toBe('');

    // Recents modal opens and allows re-selecting saved query
    const recentsBtn = harness.container.querySelector<HTMLButtonElement>('[data-test-id="telemetry-recents-open"]');
    expect(recentsBtn?.textContent).toContain('Recents (');
    act(() => {
      recentsBtn?.click();
    });
    const recentRow = Array.from(harness.container.querySelectorAll<HTMLTableRowElement>('tr.tel-row'))
      .find((r) => r.querySelector('.tel-recents__query')?.textContent === 'level=error');
    expect(recentRow).not.toBeNull();
    act(() => {
      recentRow?.click();
    });
    await flushMicrotasks();
    expect(telemetryStateStore.readUrlState().q).toBe('level=error');
  });
});
