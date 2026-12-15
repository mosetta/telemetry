import { describe, expect, it } from 'vitest';
import { TelemetryIngestController } from '../server/src/ingestController';
import { MemoryTelemetryStore } from '../server/src/memory';
import service from '../tiles/telemetryWorkspace/telemetryWorkspace.server';
import { testDatabase } from './database';

describe('palette with an independent collector', () => {
  it('ingests events, runs all six tools, reads the pipeline, resolves three badge kinds and mutes a critical alert', async () => {
    const secret = 'fixture';
    const collector = new TelemetryIngestController({ store: new MemoryTelemetryStore(), secret, flushIntervalMs: 0 });
    const database = testDatabase();
    const events = Array.from({ length: 6 }, (_, index) => ({
      projectId: index === 5 ? 'other' : 'shop', traceId: 'trace-1234', level: 'error', stage: 'client', kind: 'error',
      ts: new Date(Date.now() - 1500).toISOString(), name: 'client.error', route: '/checkout', pageId: 'checkout',
      tileBrand: '@shop/ui', tileName: 'pay', tileVersion: '1.0.0', nodeId: 'purchase', tileSide: 'component',
    }));
    const caller = {
      async fetch(request: Request) {
        const { pathname, search } = new URL(request.url);
        const binding = '/__mosetta__/bindings/collector/';
        expect(pathname.startsWith(binding)).toBe(true);
        const path = '/v1/palette/' + pathname.slice(binding.length) + search;
        return collector.handle(new Request('https://collector.test' + path, {
          method: request.method,
          headers: { 'x-mosetta-ingest-secret': secret, 'x-mosetta-project-id': 'shop' },
          ...(request.method === 'POST' ? { body: await request.text() } : {}),
        }));
      },
    };
    async function call(action: string, input = {}) {
      const result = await service.fetch(new Request('https://project.test/api/server-action/@mosetta/telemetry@0.1.1/telemetryWorkspace/server/' + action, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-mosetta-project-access': JSON.stringify({ projectId: 'shop', scopeIds: ['common'] }),
          'x-mosetta-identity': JSON.stringify({ may: [{ projectId: 'shop', permission: '*', scopeId: '*' }] }),
        },
        body: JSON.stringify(input),
      }), { DATABASE: database, CALLER_OUTBOUND: caller });
      const reply = await result.json();
      expect(result.status, action + ': ' + JSON.stringify(reply)).toBe(200);
      return reply;
    }
    try {
      const sent = await collector.handle(new Request('https://collector.test/v1/server', {
        method: 'POST', headers: { 'x-mosetta-ingest-secret': secret }, body: JSON.stringify({ events }),
      }));
      expect(await sent.json()).toMatchObject({ accepted: 6 });
      expect(await call('readSchema')).toMatchObject({ fields: expect.arrayContaining(['route']) });
      expect(await call('query', { q: 'level=error | stats count' })).toMatchObject({ rows: [{ count: 5 }] });
      expect(await call('readView', { view: 'pipeline' })).toMatchObject({ totalEvents: 5 });
      expect((await call('trace', { traceId: 'trace-1234' })).rows).toHaveLength(5);
      const dashboard = { title: 'Errors', slug: 'errors', widgets: [{ id: 'one', title: 'Errors', viz: 'kpi', query: '| stats errors' }] };
      expect(await call('saveDashboard', dashboard)).toMatchObject(dashboard);
      expect(await call('listDashboards')).toMatchObject({ dashboards: [dashboard] });
      expect((await call('health')).alerts).toMatchObject([{ value: 5, route: '/checkout', rule: { severity: 'critical' } }]);
      const targets = { entities: [
        { kind: 'page', id: 'checkout', pattern: '/checkout' },
        { kind: 'block', id: 'purchase', page: 'checkout' },
        { kind: 'palette', id: '@shop/ui', version: '1.0.0' },
      ] };
      expect(await call('entityBadges', targets)).toMatchObject(targets.entities.map(({ id }) => ({ entityId: id, tone: 'danger' })));
      await call('changeView', { resource: 'alerts', id: 'tile-errors', method: 'PATCH', value: { mutedUntilMs: Date.now() + 60000 } });
      expect(await call('entityBadges', targets)).toEqual([]);
    } finally {
      await collector.close();
    }
  });
});
