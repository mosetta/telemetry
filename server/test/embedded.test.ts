import http from 'node:http';
import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { ClickHouseTelemetryStore } from '../src/clickhouseStore';
import { normalizeServerBatch } from '../src/ingestBatch';
import { startCollector } from '../src/ingestEmbedded';
import { INGEST_SECRET_HEADER } from '../src/ingestAuth';
import { TelemetryTailStream } from '../src/ingestTail';

const env = { TELEMETRY_INGEST_SECRET: 'test-secret', TELEMETRY_INGEST_HOST: '0.0.0.0' };
const headers = { [INGEST_SECRET_HEADER]: env.TELEMETRY_INGEST_SECRET };
const body = JSON.stringify({ events: [{ projectId: 'site', traceId: 'event', name: 'probe', attrs: { password: 'private' } }] });

async function processBatch(request: Request) {
  expect(request.url).toBe('https://telemetry.invalid/batch');
  expect(request.headers.has(INGEST_SECRET_HEADER)).toBe(false);
  const batch = await normalizeServerBatch(request);
  return batch instanceof Response ? batch : Response.json(batch);
}

describe('embedded collector', () => {
  it('authenticates before dispatch, keeps the listener private, and does not own process shutdown', async () => {
    const listeners = () => ['SIGTERM', 'SIGINT'].map(event => process.listenerCount(event));
    const initial = listeners();
    const dispatch = vi.fn(processBatch);
    const server = await startCollector(env, dispatch, 0);
    const url = 'http://127.0.0.1:' + server.port + '/v1/server';
    try {
      expect(listeners()).toEqual(initial);
      expect(server.server.address()).toMatchObject({ address: '127.0.0.1' });
      expect((await fetch(url, { method: 'POST', body })).status).toBe(401);
      expect(dispatch).toHaveBeenCalledOnce(); // boot probe only
      const post = (body: string) => fetch(url, { method: 'POST', headers, body });
      expect((await post('{')).status).toBe(400);
      expect((await post('x'.repeat(513 * 1024))).status).toBe(413);
      expect((await post('x'.repeat(601 * 1024))).status).toBe(413);
      expect((await post(body)).status).toBe(202);
      const query = await fetch(url.replace('server', 'query?projectId=site'), { headers });
      expect(await query.json()).toMatchObject({ total: 1, events: [{ name: 'probe', attrs: { password: '[REDACTED]' } }] });
    } finally {
      await server.close();
    }
    expect(listeners()).toEqual(initial);
    expect(server.server.listening).toBe(false);
  });

  it('keeps state across calls, drains responses, and only recovers locally on contention', async () => {
    const cancelled = vi.fn();
    const reply = (status: number) => new Response(new ReadableStream({ cancel: cancelled }), { status });
    const dispatch = vi.fn(processBatch);
    const server = await startCollector(env, dispatch, 0);
    const post = () => server.service.handle(new Request('http://127.0.0.1/v1/server', { method: 'POST', headers, body }));
    try {
      dispatch.mockResolvedValueOnce(reply(503));
      expect(await (await post()).json()).toEqual({ accepted: 1, dropped: 0 });
      dispatch.mockResolvedValueOnce(reply(546));
      expect((await post()).status).toBe(503);
      expect(cancelled).toHaveBeenCalledTimes(2);
      const responses = await Promise.all(Array.from({ length: 10 }, post));
      expect(responses.every(response => response.status === 202)).toBe(true);
      expect(server.service.stats.accepted).toBe(11);
    } finally {
      await server.close();
    }
    expect(server.service.stats).toMatchObject({ accepted: 11, flushed: 11, dropped: 0 });
  });

  it('detaches a stalled tail subscriber before it can retain unbounded events', async () => {
    const unsubscribe = vi.fn();
    const events = await normalizeServerBatch(new Request('https://probe.invalid/', { method: 'POST', body }));
    if (events instanceof Response) throw Error('Expected valid batch');
    let notify!: () => void;
    const tail = TelemetryTailStream.createResponse({
      url: new URL('https://probe.invalid/v1/tail?projectId=site'),
      signal: new AbortController().signal,
      subscribe(_project, listener) {
        const batch = Array.from({ length: 300 }, () => events[0]);
        notify = () => listener(batch);
        return unsubscribe;
      },
    });
    try {
      for (let i = 0; i < 50 && !unsubscribe.mock.calls.length; i++) notify();
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect((await tail.arrayBuffer()).byteLength).toBeLessThan(2 * 1024 * 1024);
    } finally {
      if (!tail.bodyUsed) await tail.body?.cancel();
    }
  });

  it('requires a working processor before it listens', async () => {
    await expect(startCollector(env, async () => Response.json([]), 0)).rejects.toThrow('worker is unavailable');
  });

  it('reports unavailable ClickHouse separately from site startup and retries migration on recovery', async () => {
    let up = false;
    const db = http.createServer((request, response) => {
      request.resume();
      response.writeHead(up ? 200 : 503).end(up ? '' : 'private error');
    });
    db.listen(0, '127.0.0.1');
    await once(db, 'listening');
    try {
      const address = db.address();
      if (!address || typeof address === 'string') throw Error('Missing TCP address');
      const server = await startCollector({ ...env, CLICKHOUSE_URL: 'http://127.0.0.1:' + address.port }, processBatch, 0);
      try {
        const health = () => fetch('http://127.0.0.1:' + server.port + '/v1/health');
        const unavailable = await health();
        expect(unavailable.status).toBe(503);
        expect(await unavailable.text()).not.toContain('private error');
        up = true;
        expect((await health()).status).toBe(200);
      } finally {
        await server.close();
      }
    } finally {
      db.close();
    }
  });

  it('shares in-flight migrations and remembers success', async () => {
    const store = new ClickHouseTelemetryStore({ url: 'http://db.invalid', fetchImpl: async () => new Response('') });
    const first = store.migrate();
    expect(store.migrate()).toBe(first);
    await first;
    expect(store.migrate()).toBe(first);
  });
});
