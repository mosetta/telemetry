import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { ClickHouseTelemetryStore } from '../src/clickhouse';
import { INGEST_SECRET_HEADER } from '../src/ingest';
import { TelemetryNodeIngestServer } from '../src/ingestNode';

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
});
