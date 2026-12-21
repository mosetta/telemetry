# Telemetry collector

The standalone server and the embedded VPS module share authentication, event validation, project schemas, the bounded write buffer, MQL, stack resolution and the live tail.

## Embedded build

From this directory, export only the module for a trusted Node host.

```sh
docker buildx build --target collector --output type=local,dest=/tmp/collector .
```

Mount `collector.mjs` read-only on the host. It exports `batchWorkerSource` (an ES module for workerd) and `startCollector(env, processBatch)`. The host supplies a named worker with no outbound network access and no bindings. Pass its fetch function as `processBatch`. The module probes the worker before binding to `127.0.0.1:9100`. It installs no process handlers. Await `instance.close()` after the site HTTP server drains and before disposing its worker loader.

The host keeps the ingestion secret, ClickHouse credentials and source map token. The isolate only parses and sanitizes bounded envelopes after authentication. On a worker capacity refusal (503), the same pure operation runs locally. No write can occur before normalization succeeds. Schema application, subscriptions, timed flushes and storage stay in the host so replacing an isolate cannot lose that state. Clients that stop consuming the live tail must reconnect when their queue fills.

Configure `TELEMETRY_INGEST_SECRET`, `CLICKHOUSE_URL`, `CLICKHOUSE_DATABASE`, `CLICKHOUSE_USER` and `CLICKHOUSE_PASSWORD` as for the standalone server. Optional source map lookup uses `SOURCE_MAP_ENDPOINT_URL` and `SOURCE_MAP_TOKEN`. Embedded startup defers migrations so analytics downtime does not prevent site startup. Check `GET /v1/health` on loopback for initial readiness. The host already batches events, so each flush waits for ClickHouse. A 202 acknowledges memory admission, not durable delivery. Overload, prolonged storage failure or process termination can lose events.

## Standalone build

The default Docker target still starts the independent HTTP service. Use it for installations where the host cannot load the module. Never publish its private port to the internet.
