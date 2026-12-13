# Mosetta Telemetry

The `@mosetta/telemetry-app` palette adds Health, Query Explorer, Alerts, Dashboards, Pipeline and Catalog to Workbench.

Connect the palette in a project with an active telemetry reader. Approve the `host.outbound` capability so the server actions can call the project's telemetry API. Review and add the four managed pages, then open `/workbench/telemetry`. The additional routes preserve links to events, metrics and the event catalog.

Health and dashboards send a single MQL batch per view. Dashboard widgets open their query in Explorer. Use the project-wide telemetry management or content editing permission to change alert rules and dashboards.

## Project MCP

| Tool | Purpose |
| --- | --- |
| `telemetry_schema` | Read fields, palette events, retention and MQL examples |
| `telemetry_query` | Run one query or up to twelve queries in a batch |
| `site_health` | Inspect affected pages, blocks, example errors and active alerts |
| `lookup_trace` | Read a trace in chronological order |
| `list_dashboards` | List saved dashboard definitions |
| `save_dashboard` | Create or replace a validated dashboard by slug |

The host selects the project and supplies a delegated identity. Every action validates the input and the caller before contacting the project. Only `save_dashboard` changes data through MCP.

## Development

Use Node.js 24 and pnpm 9.15.9. All SDK dependencies come from npm.

```sh
pnpm install --frozen-lockfile
pnpm check
out=$(mktemp -d)
pnpm build --out "$out"
node test/verifyBuild.mjs "$out"
```

## Staging

Run `node scripts/stage.mjs prepare stage-vps` to build against the current platform catalog and verify the generated action schemas. Run the manual stage workflow on main to publish a new version. It reads `MOSETTA_OPERATOR_TOKEN` from the selected staging environment and verifies the published manifest and managed pages. The two allowed targets are `stage-cf` and `stage-vps`.
