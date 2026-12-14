import { describe, expect, it } from 'vitest';
import { RequestTrace, TraceIdGenerator } from '../src/index';
import { MemoryTelemetryStore } from '../src/memory';
import { INGEST_SECRET_HEADER, TelemetryIngestController } from '../src/ingest';
import { TelemetryNodeIngestServer } from '../src/ingestNode';

describe('Project binding', () => {
  it('proxies host telemetry query and pipeline scoped strictly to the site projectId', async () => {
    const secret = 'host-telemetry-integration-secret';
    const store = new MemoryTelemetryStore(1000);
    const server = await TelemetryNodeIngestServer.start({ store, secret, host: '127.0.0.1', port: 0, flushIntervalMs: 0 });
    try {
      const ingestUrl = `http://127.0.0.1:${server.port}`;

      const tA = TraceIdGenerator.newTraceId();
      const trA = new RequestTrace({ projectId: 'site-a', traceId: tA, route: '/product/:id', pageId: 'product' });
      trA.step('request.start', 'edge');
      trA.step('request.passed', 'gate');
      trA.step('route.matched', 'route', { attrs: { productId: 'sku-77' } });

      const trB = new RequestTrace({ projectId: 'site-b', traceId: TraceIdGenerator.newTraceId(), route: '/product/:id', pageId: 'product' });
      trB.step('request.start', 'edge', { attrs: { productId: 'sku-77' } });
      trA.step('client.error', 'client', { kind: 'error', level: 'error', message: 'Like button failed', attrs: { productId: 'sku-77' } });
      trA.step('lazy.loaded', 'client', { attrs: { productId: 'sku-77' } });
      const written = await fetch(ingestUrl + '/v1/server', {
        method: 'POST', headers: { [INGEST_SECRET_HEADER]: secret },
        body: JSON.stringify({ events: [...trA.toEvents(), ...trB.toEvents()] }),
      });
      expect(written.status).toBe(202);

      const base = ingestUrl + '/v1/palette/';
      const headers = { 'x-mosetta-project-id': 'site-a', [INGEST_SECRET_HEADER]: secret };
      const post = (body: unknown) => fetch(base + 'query', { method: 'POST', headers, body: JSON.stringify(body) });
      expect((await fetch(base + 'schema')).status).toBe(401);
      expect((await fetch(base + 'pipeline', { headers: { [INGEST_SECRET_HEADER]: secret } })).status).toBe(403);
      expect((await fetch(base + 'pipeline?projectId=site-b', { headers })).status).toBe(400);
      expect((await post({ projectId: 'site-b', q: '' })).status).toBe(400);
      expect((await fetch(base + 'server', { headers })).status).toBe(404);

      const schema = await fetch(base + 'schema', { headers });
      expect(schema.status).toBe(200);
      expect(await schema.json()).toMatchObject({
        projectId: 'site-a', events: expect.arrayContaining([expect.objectContaining({ name: 'client.error' })]),
        mql: expect.anything(), fields: expect.anything(), retention: { rawDays: 14 },
      });

      const qRes = await post({ q: 'productId=sku-77' });
      expect(qRes.status).toBe(200);
      const qBody = await qRes.json() as { totalEvents: number; rows: Array<{ projectId: string; name: string }> };
      expect(qBody.totalEvents).toBe(3);
      expect(qBody.rows.every(e => e.projectId === 'site-a')).toBe(true);
      expect(qBody.rows.map(e => e.name).sort()).toEqual(['client.error', 'lazy.loaded', 'route.matched']);
      const aggregate = await post({ q: 'level=error | count by route' });
      expect(await aggregate.json()).toMatchObject({ kind: 'table', rows: [{ route: '/product/:id', count: 1 }] });
      const invalid = await post({ q: 'level=error | unknownfn by route' });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({ error: { code: 'INVALID_QUERY' } });

      const pRes = await fetch(base + 'pipeline?route=/product/:id', { headers });
      expect(pRes.status).toBe(200);
      const pBody = await pRes.json() as { rootTraces: number; totalErrors: number; nodes: Array<{ name: string }> };
      expect(pBody.rootTraces).toBe(1);
      expect(pBody.totalErrors).toBe(1);
      expect(pBody.nodes.some((n) => n.name === 'client.error')).toBe(true);
      expect(pBody.nodes.some((n) => n.name === 'lazy.loaded')).toBe(true);

      for (const path of ['/v1/e', '/__mosetta__/t']) {
        const response = await fetch(ingestUrl + path, { method: 'POST', body: '{}' });
        expect(response.status).toBe(404);
      }
    } finally {
      await server.close();
    }
  });
});

describe('Project binding errors', () => {
  it('fails closed on wrong collector credentials and reports invalid input before executing a query', async () => {
    const service = new TelemetryIngestController({
      store: new MemoryTelemetryStore(), secret: 'private-test', flushIntervalMs: 0,
    });
    try {
      const request = (body: string, token = 'private-test') => service.handle(new Request('https://collector.test/v1/palette/query', {
        headers: { [INGEST_SECRET_HEADER]: token, 'x-mosetta-project-id': 'site-a' }, method: 'POST', body,
      }));
      for (const token of ['', 'private-tesx', 'private-test, private-test']) {
        const response = await request('{', token);
        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
      }
      const invalid = await request('{');
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({ error: { code: 'INVALID_JSON' } });
      const oversized = await request(JSON.stringify({ q: '🌍'.repeat(25_000) }));
      expect(oversized.status).toBe(413);
      expect(await oversized.json()).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } });
      for (const input of [null, [], { queries: [] }, { q: 42 }, { q: 'level=error | invalid' }]) {
        const response = await request(JSON.stringify(input));
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: { code: 'INVALID_QUERY' } });
      }
    } finally {
      await service.close();
    }
  });

  it('keeps internal failures out of the palette and returns partial batch results', async () => {
    const fail = async () => { throw new Error('confidential database detail'); };
    const service = new TelemetryIngestController({
      store: { writeBatch: fail, query: fail, pipeline: fail, aggregate: fail, executeMql: fail },
      secret: 'private-test', flushIntervalMs: 0,
    });
    const base = 'https://collector.test/v1/palette/';
    const headers = { [INGEST_SECRET_HEADER]: 'private-test', 'x-mosetta-project-id': 'site-a' };
    const query = (input: unknown) => service.handle(new Request(base + 'query', {
      headers, method: 'POST', body: JSON.stringify(input),
    }));
    try {
      const pipeline = await service.handle(new Request(base + 'pipeline', { headers }));
      expect(pipeline.status).toBe(500);
      expect(await pipeline.json()).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Telemetry request failed' } });
      const single = await query({ q: '' });
      expect(single.status).toBe(502);
      expect(await single.json()).toMatchObject({ error: { code: 'TELEMETRY_BACKEND_ERROR' } });
      const batch = await query({ queries: [{ id: 'events', q: '' }, { id: 'malformed', q: '(' }] });
      expect(batch.status).toBe(200);
      const body = await batch.json();
      expect(JSON.stringify(body)).not.toContain('confidential');
      expect(body.results).toMatchObject([
        { id: 'events', error: { code: 'TELEMETRY_BACKEND_ERROR' } },
        { id: 'malformed', error: { code: 'INVALID_QUERY' } },
      ]);
    } finally {
      await service.close();
    }
  });
});
