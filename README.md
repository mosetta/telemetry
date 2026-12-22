# Mosetta Telemetry

The MIT-licensed `@mosetta/telemetry` palette adds Health, Query Explorer, Alerts, Dashboards, Pipeline and Catalog to Workbench. The independent [collector](server/) accepts event batches, runs MQL queries, stores events in ClickHouse and resolves stack frames via the host's read-only source map API.

## Connect a project

1. [Run the collector and ClickHouse](deploy/vps/README.md). The deployment guide also covers S3 persistence, backups and restoration.
2. Configure the host's event sink and private `collector` service binding for `@mosetta/telemetry`. The service base URL ends in `/v1/palette`. The host supplies the project ID and ingest secret on the private connection. Keep these credentials out of tile settings and browser code.
3. Enable the palette, approve `host.outbound`, and install its four managed pages. Open `/workbench/telemetry`. The other routes preserve links to events, metrics and the event catalog.

The Workbench navigation link uses `workbench.sidebar.links`. Home displays critical alerts through `workbench.home.banners`. The `mosetta.entity-badges` provider matches active alerts to a batch of pages, Canvas blocks or palette versions. The site owner can disable each extension in Tile palettes.

## Investigate a slow page list

In **Query Explorer**, choose **listPages phase latency** to compare the count, median, p95 and maximum time for each recorded phase. Check the count and maximum before interpreting percentiles from a small sample. You can run the same query through `telemetry_query`.

```
stage=action and event=workbench.action.phase and attrs.actionName="listPages" | stats count, p50(duration), p95(duration), max(duration) by attrs.phase | sort p95_duration desc
```

Choose **listPages requests** and select **Timings** in a row, or open **Trace timings** and paste the response's `x-mosetta-trace-id`. Explorer reads up to 200 events from the last 14 days in the current project. The original query stays open. This view also accepts IDs for instrumented public requests and server actions.

Bars show measured intervals. Start times are relative to the beginning of the trace. An unpositioned phase has a duration only. An event marked **elapsed** measures time since the trace started, so use `runner.render` for the render phase itself. SQL labels such as `read.sql.*` appear when the host emits them. They measure calls at the application boundary. Phases can overlap or include other phases. Use the request or Workbench action row for the total.

## Measure a server action in your own palette

Inject `@DiInject(TELEMETRY_TOKEN) private readonly telemetry: ITelemetry` from `@mosetta/server-action/server` in your server action constructor. Wrap the operation you want to measure. For example, this method times one query including queueing and transport.

```ts
private async readCatalog() {
  const started = Date.now();
  try {
    return await this.db.prepare('SELECT id, name FROM products ORDER BY id LIMIT 20').all();
  } finally {
    this.telemetry.event('action.phase', { phase: 'catalog.read' }, {
      durationMs: Math.max(0, Date.now() - started),
    });
  }
}
```

Choose **Application checkpoints** in Explorer. Trace timings labels this measurement `app.catalog.read`. Use stable labels for operations. Keep SQL, parameters, customer identifiers and exception messages out of events. The host supplies the project and trace ID. An interval can include time spent waiting on another operation. Do not add overlapping durations. A browser may reuse a trace ID for several operations.

## Alerts and dashboards

The palette initializes its own database through `DATABASE_TOKEN`. Rules and dashboards stay with the project across palette releases. The project-wide `@mosetta/telemetry.manage` or `content.edit` permission allows changes. Muting a rule affects the entire project. Alert evaluation batches up to twelve enabled rules in one MQL request.

To migrate existing data, use a consistent, offline SQLite snapshot of the old registry and the isolated palette database for the same project. Pause writes for the transfer. With Node.js 24, run the following from the repository root.

```sh
node tools/moveStore.mjs export "$PROJECT_ID" registry.sqlite snapshot.json
node tools/moveStore.mjs import "$PROJECT_ID" snapshot.json palette.sqlite
```

The exporter reads only the selected project's rules and dashboards and creates a new, owner-only snapshot. Keep the snapshot private. Import checks the project and verifies every copied row inside a transaction. Identical rows are skipped, conflicting data rolls back the import, and the original registry is unchanged. Check the rules and dashboards after switching to the new database.

## Experiments

The host tags every event of a visit with the experiments its page runs. `attrs.experiments` holds the shown branches as JSON, and `experimentsPreview` is `true` for a QA visit that forces branches with `?__exp=`. Each time a page with experiments is shown (server render, revalidation, or the document of an in-place navigation) the host counts one `exposure` event per experiment, with `experiment` and `branch`. Browser events carry the tags of the page that started the app.

QA visits are marked and left out of results, never dropped. Read one experiment in Explorer:

```
last=7d event=exposure and attrs.experiment="@mosetta/experiments:pricing_split" and not has:experimentsPreview | stats count, visitors by attrs.branch
```

Another palette reads the same table through the `mosetta.experiment-results` data extension point. Send `{ window, goal?, experiments: [{ reference, branches }] }` with a window of `24h`, `7d` or `14d` and receive exposures, daily visitors and, for a goal, the exposed visitors who fired that event later. The first two branches get a two-sided 95% comparison. A result is `no-data` without exposures and `low-sample` while any branch has fewer than 100 exposed visitors or 30 conversions; the table names no leader on a small sample. A visitor is the daily hash, so a conversion counts when it happens on the day of its exposure.

## Project MCP

| Tool | Purpose |
| --- | --- |
| `telemetry_schema` | Read fields, palette events, retention and MQL examples |
| `telemetry_query` | Run one query or up to twelve queries in a batch |
| `site_health` | Inspect affected pages, blocks, example errors and active alerts |
| `lookup_trace` | Read a trace in chronological order |
| `list_dashboards` | List saved dashboard definitions |
| `save_dashboard` | Create or replace a validated dashboard by slug |

The host selects the project and supplies a delegated identity. Every action validates the input and caller. Only `save_dashboard` changes data through MCP.

## Development

Use Node.js 24 and pnpm 9.15.9. The palette and collector pin their SDK dependencies from npm. Integration tests exercise an in-memory collector and SQLite.

```sh
pnpm install --frozen-lockfile
pnpm --dir server install --frozen-lockfile
pnpm check
pnpm test
out=$(mktemp -d)
pnpm build --out "$out"
node test/verifyBuild.mjs "$out"
```

For a local collector without ClickHouse, set `TELEMETRY_INGEST_SECRET`, omit `CLICKHOUSE_URL` and run `pnpm --dir server build` followed by `pnpm --dir server start`. This mode keeps a bounded event history in memory.

## Staging

Run `node scripts/stage.mjs prepare stage-vps` to validate a build against the current platform catalog. The manual stage workflow on main publishes an immutable version to the selected stage and verifies the manifest and managed pages. It reads `MOSETTA_OPERATOR_TOKEN` from the selected staging environment. The two targets are `stage-cf` and `stage-vps`.
