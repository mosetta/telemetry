import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { ClickHouseTelemetryStore } from '../src/clickhouse';
import { INGEST_SECRET_HEADER } from '../src/ingest';
import { TelemetryNodeIngestServer } from '../src/ingestNode';
import { experimentResultsQueries, foldExperimentResults } from '../src/query';
import type { IExperimentResultsQuery, ITelemetryMqlBatchResult } from '../src/query';
import { GOAL, HERO, PRICE, PROJECT, SPLIT, experimentVisits } from './helpers/experimentVisits';

const clickhouseUrl = process.env.MOSETTA_TEST_CLICKHOUSE_URL;

// Real HTTP and ClickHouse, with a synthetic private map served by a separate HTTP host.
describe.skipIf(!clickhouseUrl)('Telemetry collector integration', () => {
  it('ingests a server error, reads an authenticated map and serves cached MQL stack metadata', async () => {
    const database = 'collector_test_' + randomBytes(12).toString('hex');
    const store = new ClickHouseTelemetryStore({ url: clickhouseUrl!, database, asyncInsert: false });
    const secret = randomBytes(32).toString('hex');
    const token = randomBytes(32).toString('hex');
    const traceId = crypto.randomUUID();
    let reads = 0;
    const host = http.createServer((request, response) => {
      const url = new URL(request.url!, 'http://127.0.0.1');
      if (request.method !== 'GET' || url.pathname !== '/v1/internal/source-map'
        || request.headers.authorization !== 'Bearer ' + token || url.searchParams.get('projectId') !== 'shop'
        || url.searchParams.get('artifact') !== '@acme/shop@1.2.3/pay/pay.server.mjs.map') {
        response.writeHead(403);
        response.end();
        return;
      }
      reads++;
      response.end(JSON.stringify({
        version: 3, file: 'pay.server.mjs', sources: ['src/pay.ts'], sourcesContent: ['privateSource()'],
        names: ['pay'], mappings: 'AAAA,CAAIA',
      }));
    });
    host.listen(0, '127.0.0.1');
    await once(host, 'listening');
    try {
      const address = host.address();
      if (!address || typeof address === 'string') throw new Error('Missing TCP address');
      const server = await TelemetryNodeIngestServer.start({
        store, secret, host: '127.0.0.1', port: 0, flushIntervalMs: 0,
        symbolicateEndpointUrl: `http://127.0.0.1:${address.port}/v1/internal/source-map`,
        symbolicateSecret: token, symbolicateIntervalMs: 0,
      });
      try {
        const base = `http://127.0.0.1:${server.port}/v1/`;
        const post = (path: string, value: unknown) => fetch(base + path, {
          method: 'POST', headers: { [INGEST_SECRET_HEADER]: secret, 'x-mosetta-project-id': 'shop' },
          body: JSON.stringify(value),
        });
        const sent = await post('server', { events: [{
          name: 'action.error', kind: 'error', stage: 'action', level: 'error', projectId: 'shop', traceId,
          tileBrand: '@acme/shop', tileVersion: '1.2.3', tileName: 'pay', tileSide: 'server',
          ts: new Date(Date.now() - 3_000).toISOString(),
          attrs: { stack: 'Error: test\n    at fn (entry.mjs:1:1)' },
        }] });
        expect(sent.status).toBe(202);
        expect(await sent.json()).toMatchObject({ accepted: 1 });
        for (let run = 0; run < 2; run++) {
          const result = await post('palette/query', { q: 'traceId=' + traceId });
          expect(result.status).toBe(200);
          const data = await result.json();
          expect(data.rows).toMatchObject([{ traceId, symbolicated: { status: 'ok', topFile: 'src/pay.ts' } }]);
          expect(JSON.stringify(data)).not.toContain('privateSource');
          expect(data.rows[0].symbolicated.sourceContext).toBeUndefined();
        }
        expect(reads).toBe(1);
      } finally {
        await server.close();
      }
    } finally {
      host.close();
      const cleanup = await fetch(clickhouseUrl!, { method: 'POST', body: 'DROP DATABASE IF EXISTS ' + database + ' SYNC' });
      expect(cleanup.ok).toBe(true);
    }
  }, 30_000);

  it('answers the experiment table from ClickHouse with the same numbers as the in-memory engine', async () => {
    const database = 'collector_experiments_' + randomBytes(12).toString('hex');
    const store = new ClickHouseTelemetryStore({ url: clickhouseUrl!, database, asyncInsert: false });
    const secret = randomBytes(32).toString('hex');
    try {
      const server = await TelemetryNodeIngestServer.start({ store, secret, host: '127.0.0.1', port: 0, flushIntervalMs: 0 });
      try {
        const base = `http://127.0.0.1:${server.port}/v1/`;
        const headers = { [INGEST_SECRET_HEADER]: secret, 'x-mosetta-project-id': PROJECT };
        // The server envelope is bounded like the host sink's batches.
        const events = experimentVisits(Date.now());
        let accepted = 0;
        for (let at = 0; at < events.length; at += 300) {
          const sent = await fetch(base + 'server', {
            method: 'POST', headers: { [INGEST_SECRET_HEADER]: secret }, body: JSON.stringify({ events: events.slice(at, at + 300) }),
          });
          accepted += ((await sent.json()) as { accepted: number }).accepted;
        }
        expect(accepted).toBe(1420);
        const query: IExperimentResultsQuery = {
          window: '24h', goal: GOAL, experiments: [{ reference: SPLIT, branches: ['A', 'B'] }, { reference: HERO, branches: ['A', 'B'] }, { reference: PRICE, branches: ['A'] }],
        };
        const batches = await Promise.all(experimentResultsQueries(query).map((queries) => fetch(base + 'palette/query', {
          method: 'POST', headers, body: JSON.stringify({ queries }),
        }).then((response) => response.json() as Promise<ITelemetryMqlBatchResult>)));
        const table = foldExperimentResults(query, batches);
        expect(table).toMatchObject({ window: '24h', goal: GOAL, goals: ['exposure', GOAL], warnings: [] });
        expect(table.results[0]).toMatchObject({
          reference: SPLIT, status: 'ok',
          branches: [
            { branch: 'A', exposures: 155, visitors: 125, conversions: 36 },
            { branch: 'B', exposures: 110, visitors: 110, conversions: 55 },
          ],
          comparison: { baseline: 'A', candidate: 'B', liftPp: 21.2, significant: true },
        });
        expect(table.results[1]).toMatchObject({
          reference: HERO, status: 'low-sample',
          branches: [{ branch: 'A', exposures: 3, visitors: 3, conversions: 3 }, { branch: 'B', exposures: 0, visitors: 0, conversions: 0 }],
        });
        expect(table.results[2]).toMatchObject({ reference: PRICE, status: 'no-data' });
        // The hand-written form of the same table works in Explorer.
        const hand = await fetch(base + 'palette/query', {
          method: 'POST', headers,
          body: JSON.stringify({ q: 'last=24h event=exposure and attrs.experiment="' + SPLIT + '" and not has:experimentsPreview | stats count, visitors by attrs.branch' }),
        });
        expect(await hand.json()).toMatchObject({ kind: 'table', rows: [{ 'data.branch': 'A', count: 155, visitors: 125 }, { 'data.branch': 'B', count: 110, visitors: 110 }] });
      } finally {
        await server.close();
      }
    } finally {
      const cleanup = await fetch(clickhouseUrl!, { method: 'POST', body: 'DROP DATABASE IF EXISTS ' + database + ' SYNC' });
      expect(cleanup.ok).toBe(true);
    }
  }, 30_000);
});
