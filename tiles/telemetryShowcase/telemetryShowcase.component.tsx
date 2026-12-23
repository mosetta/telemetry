import { useState } from 'react';
import type { ReactElement } from 'react';
import { defineComponentSide, useAddToHead, useIsPreviewMode, useSettings, useStyler } from '@mosetta/react';
import type { IComponentSide } from '@mosetta/react';
import { PlatformTheme, ThemeToggle, usePlatformTheme } from '@mosetta/ui';
import '@mosetta/ui/base.css';
import '@mosetta/ui/platform-theme.css';
import './telemetryShowcase.styles.css';

export interface ITelemetryShowcaseSettings {
  readonly cabinetOrigin?: string;
  readonly docsOrigin?: string;
  readonly projectOrigin?: string;
}

const DEFAULT_SETTINGS: Required<ITelemetryShowcaseSettings> = {
  cabinetOrigin: 'https://platform.mosetta.link',
  docsOrigin: 'https://docs.mosetta.dev',
  projectOrigin: 'https://telemetry.mosetta.link',
};

interface IMqlPresetRow {
  readonly subject: string;
  readonly stage: string;
  readonly metric: string;
  readonly latency: string;
  readonly status: 'ok' | 'warn' | 'error';
  readonly statusLabel: string;
}

interface IMqlPreset {
  readonly id: string;
  readonly label: string;
  readonly query: string;
  readonly summary: string;
  readonly columns: readonly [string, string, string, string, string];
  readonly rows: readonly IMqlPresetRow[];
}

const MQL_PRESETS: readonly IMqlPreset[] = [
  {
    id: 'routes',
    label: 'Top routes (24h)',
    query: 'event=request.end ts>=now-24h | stats count(), p95(durationMs) by route',
    summary: '4 routes · 18,420 matched events',
    columns: ['Route', 'Stage', 'Requests', 'p95 Latency', 'Health'],
    rows: [
      { subject: '/', stage: 'edge', metric: '9,840', latency: '28 ms', status: 'ok', statusLabel: 'Healthy' },
      { subject: '/pricing', stage: 'ssr', metric: '4,210', latency: '64 ms', status: 'ok', statusLabel: 'Healthy' },
      { subject: '/docs/getting-started', stage: 'ssr', metric: '3,190', latency: '79 ms', status: 'ok', statusLabel: 'Healthy' },
      { subject: '/checkout', stage: 'ssr', metric: '1,180', latency: '186 ms', status: 'warn', statusLabel: 'Elevated' },
    ],
  },
  {
    id: 'errors',
    label: 'Errors by tile',
    query: 'level=error ts>=now-6h | stats count() by tileName, stage',
    summary: '3 tiles · 14 error events',
    columns: ['Tile', 'Stage', 'Errors', 'p95 Latency', 'Severity'],
    rows: [
      { subject: 'checkoutForm', stage: 'server', metric: '9', latency: '412 ms', status: 'error', statusLabel: 'Critical' },
      { subject: 'pricingTable', stage: 'ssr', metric: '3', latency: '145 ms', status: 'warn', statusLabel: 'Warning' },
      { subject: 'newsletterBox', stage: 'client', metric: '2', latency: '38 ms', status: 'warn', statusLabel: 'Warning' },
    ],
  },
  {
    id: 'traces',
    label: 'Recent slow traces',
    query: 'durationMs>150 ts>=now-1h | select traceId, route, stage, durationMs',
    summary: '3 traces · sampled end-to-end',
    columns: ['Trace ID', 'Stage', 'Route', 'Duration', 'Outcome'],
    rows: [
      { subject: 'tr_9a41f0c2e8', stage: 'ssr', metric: '/checkout', latency: '318 ms', status: 'error', statusLabel: '502 Upstream' },
      { subject: 'tr_7c12d84a11', stage: 'edge', metric: '/pricing', latency: '194 ms', status: 'warn', statusLabel: '200 Slow' },
      { subject: 'tr_4e88b31f05', stage: 'server', metric: '/api/cart', latency: '162 ms', status: 'ok', statusLabel: '200 OK' },
    ],
  },
] as const;

const HIGHLIGHTS = [
  {
    title: 'MQL Query Explorer',
    body: 'Filter structured edge, SSR, server-action, and client events with autocomplete, saved recents, and instant aggregations.',
  },
  {
    title: 'Route Pipeline & Trace Graph',
    body: 'Follow requests from edge entry through SSR render and tile actions, then drill directly into slow or failing traces.',
  },
  {
    title: 'Alerts, Banners & Dashboards',
    body: 'Define threshold alerts that surface critical banners on Workbench Home and save custom dashboards for your team.',
  },
  {
    title: 'Six Typed MCP Tools',
    body: 'Give AI assistants safe read-only query, schema, health, trace lookup, and dashboard tools scoped strictly to the project.',
  },
] as const;

function installHrefOf(cabinetOrigin: string, projectOrigin: string): string {
  const from = typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)
    ? window.location.origin
    : projectOrigin;
  const base = cabinetOrigin.replace(/\/+$/, '');
  return `${base}/install?${new URLSearchParams({ from, palette: '@mosetta/telemetry' }).toString()}`;
}

function MqlExplorerPreview(): ReactElement {
  const [presetId, setPresetId] = useState<string>(MQL_PRESETS[0].id);
  const active = MQL_PRESETS.find((preset) => preset.id === presetId) ?? MQL_PRESETS[0];

  return (
    <section className="tlsc-studio"
             aria-label="Interactive MQL Telemetry preview"
             data-test-id="telemetry-showcase-preview">
      <div className="tlsc-studio__bar">
        <span className="tlsc-badge">@mosetta/telemetry · Local MQL sample dataset</span>
        <div className="tlsc-studio__tabs"
             role="group"
             aria-label="MQL query presets">
          {MQL_PRESETS.map((preset) => (
            <button key={preset.id}
                    type="button"
                    className={`tlsc-tab${active.id === preset.id ? ' tlsc-tab--active' : ''}`}
                    data-test-id={`telemetry-showcase-preset-${preset.id}`}
                    onClick={() => setPresetId(preset.id)}>
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="tlsc-query"
           data-test-id="telemetry-showcase-mql">
        <code>{active.query}</code>
        <span className="tlsc-badge">{active.summary}</span>
      </div>

      <div className="tlsc-table-wrap">
        <table className="tlsc-table"
               data-test-id="telemetry-showcase-table">
          <thead>
            <tr>
              {active.columns.map((column) => (
                <th key={column}
                    scope="col">{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {active.rows.map((row) => (
              <tr key={`${active.id}-${row.subject}`}>
                <td className="tlsc-mono">{row.subject}</td>
                <td className="tlsc-mono">{row.stage}</td>
                <td className="tlsc-mono">{row.metric}</td>
                <td className="tlsc-mono">{row.latency}</td>
                <td>
                  <span className={`tlsc-status tlsc-status--${row.status}`}>{row.statusLabel}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const telemetryShowcaseSide: IComponentSide<ITelemetryShowcaseSettings> & { readonly private: true } = {
  private: true,
  Component() {
    const styler = useStyler();
    const settings = useSettings<ITelemetryShowcaseSettings>();
    const addToHead = useAddToHead();
    const isPreview = useIsPreviewMode();
    const { theme, toggleTheme } = usePlatformTheme({
      defaultTheme: 'dark',
      scope: 'site',
      storageKey: 'mosetta.site.telemetry.theme',
      isolated: isPreview || undefined,
    });

    if (!isPreview) {
      addToHead('nc-theme-boot', 'script', {}, PlatformTheme.bootstrapScript({
        defaultTheme: 'dark',
        scope: 'site',
        storageKey: 'mosetta.site.telemetry.theme',
      }));
    }

    const cabinetOrigin = settings.cabinetOrigin || DEFAULT_SETTINGS.cabinetOrigin;
    const docsOrigin = settings.docsOrigin || DEFAULT_SETTINGS.docsOrigin;
    const projectOrigin = settings.projectOrigin || DEFAULT_SETTINGS.projectOrigin;
    const installHref = installHrefOf(cabinetOrigin, projectOrigin);

    return (
      <div {...styler.part('root')}
           className="dui-root tlsc-page"
           data-theme={theme}
           data-test-id="telemetry-showcase">
        <header className="tlsc-topbar">
          <div className="tlsc-topbar__inner">
            <a className="tlsc-brand"
               href="#top">
              <span className="tlsc-brand__mark"
                    aria-hidden="true">M</span>
              <span>Mosetta Telemetry</span>
              <span className="tlsc-brand__tag">@mosetta/telemetry</span>
            </a>
            <nav className="tlsc-nav"
                 aria-label="Telemetry showcase navigation">
              <a className="tlsc-nav__link"
                 href={cabinetOrigin}
                 rel="noreferrer">Cabinet</a>
              <a className="tlsc-nav__link"
                 href={docsOrigin}
                 rel="noreferrer">Docs</a>
              <ThemeToggle theme={theme}
                           onToggle={toggleTheme}
                           testId="telemetry-showcase-theme-toggle" />
            </nav>
          </div>
        </header>

        <main id="top"
              className="tlsc-main">
          <section className="tlsc-hero">
            <span className="tlsc-eyebrow">Official Mosetta Palette · Project Observability</span>
            <h1 className="tlsc-title">Inspect traces, MQL metrics, alerts, and site health in one place.</h1>
            <p className="tlsc-lead">
              Explore live edge, SSR, and client events at /workbench/telemetry, monitor route pipelines, configure
              alerts, and expose typed telemetry queries to MCP assistants.
            </p>
            <div className="tlsc-actions">
              <a className="tlsc-btn tlsc-btn--primary"
                 data-test-id="palette-showcase-install"
                 href={installHref}>Connect to my site</a>
              <a className="tlsc-btn tlsc-btn--ghost"
                 href={docsOrigin}
                 rel="noreferrer">Read documentation</a>
            </div>
            <ul className="tlsc-pills"
                aria-label="Included Workbench routes">
              <li className="tlsc-pill">/workbench/telemetry</li>
              <li className="tlsc-pill">/workbench/telemetry/events</li>
              <li className="tlsc-pill">/workbench/telemetry/metrics</li>
              <li className="tlsc-pill">/workbench/telemetry/catalog</li>
            </ul>
          </section>

          <MqlExplorerPreview />

          <section className="tlsc-grid"
                   aria-label="Key capabilities">
            {HIGHLIGHTS.map((item) => (
              <article key={item.title}
                       className="tlsc-card">
                <h2 className="tlsc-card__title">{item.title}</h2>
                <p className="tlsc-card__body">{item.body}</p>
              </article>
            ))}
          </section>

          <footer className="tlsc-footer">
            <span>@mosetta/telemetry · Published from its own independent project catalog</span>
            <a className="tlsc-nav__link"
               href={installHref}>Connect via Install Deep-link</a>
          </footer>
        </main>
      </div>
    );
  },
  defaultSettings() {
    return DEFAULT_SETTINGS;
  },
};

export default defineComponentSide<ITelemetryShowcaseSettings>(telemetryShowcaseSide);
