import { describe, expect, it, vi } from 'vitest';
import type { ITelemetryEvent } from '../src/types';
import { ClickHouseSqlBuilder } from '../src/clickhouseSql';
import { TelemetrySymbolicationWorker } from '../src/ingestSymbolicator';
import { MemoryTelemetryStore } from '../src/memory';
import { computeStackHash, SourceMapSymbolicator } from '../src/symbolicate';
import { TelemetryIngestController, INGEST_SECRET_HEADER } from '../src/ingest';

// Valid Source Map v3 mapping generated line 1 col 0 -> src/checkout.ts line 3 col 4 ("chargeCard")
const SAMPLE_SOURCE = [
  'export function prepare() {',
  '  return 1;',
  '}',
  'export function chargeCard(amount: number) {',
  '  if (amount <= 0) throw new Error("invalid amount");',
  '  return amount;',
  '}',
].join('\n');

const SAMPLE_MAP = JSON.stringify({
  version: 3,
  file: 'component.js',
  sources: ['src/checkout.ts'],
  sourcesContent: [SAMPLE_SOURCE],
  names: ['chargeCard'],
  mappings: 'AAIA,IAAMA',
});

const SAMPLE_STACK = [
  'Error: invalid amount',
  '    at e (https://code.example.test/projects/shop/@acme/shop@1.0.0/checkout/checkout.component.js:1:1)',
].join('\n');

function makeErrorEvent(projectId = 'proj_shop'): ITelemetryEvent {
  return {
    ts: new Date().toISOString(),
    projectId,
    traceId: '01950000-0000-7000-8000-000000000099',
    visitorHash: '',
    kind: 'error',
    level: 'error',
    name: 'client.error',
    stage: 'client',
    host: 'shop.example.test',
    route: '/checkout',
    pageId: 'checkout',
    path: '/checkout',
    tileBrand: '@acme/shop',
    tileName: 'checkout',
    tileVersion: '1.0.0',
    tileSide: 'component',
    nodeId: 'n1',
    statusCode: 500,
    durationMs: 12,
    errorFingerprint: 'fp1',
    message: 'invalid amount',
    attrs: { stack: SAMPLE_STACK },
  };
}

describe('Collector source map symbolication', () => {
  it('ClickHouse migrations include stack_hash and ReplacingMergeTree telemetry_symbolicated_stacks without sourcesContent', () => {
    const ddl = ClickHouseSqlBuilder.migrations({ retentionDays: 14 }).join('\n');
    expect(ddl).toContain('stack_hash');
    expect(ddl).toContain('cityHash64');
    expect(ddl).toContain('CREATE TABLE IF NOT EXISTS telemetry_symbolicated_stacks');
    expect(ddl).toContain('ReplacingMergeTree(symbolicated_at)');
    expect(ddl).toContain('ORDER BY (project_id, stack_hash)');
    expect(ddl).toContain('TTL toDateTime(symbolicated_at) + INTERVAL 14 DAY DELETE');
    expect(ddl).not.toContain('sourcesContent');
    expect(ddl).not.toContain('sources_content');
  });

  it('SourceMapSymbolicator resolves frames, caches .map in LRU, gates sourceContext, and degrades safely on missing/invalid maps', async () => {
    const readMap = vi.fn((key: string) => Promise.resolve(
      key === '@acme/shop@1.0.0/checkout/checkout.component.js.map' ? SAMPLE_MAP : null,
    ));
    const sym = new SourceMapSymbolicator({ readMap });

    const withoutCtx = await sym.symbolicate({
      rawStack: SAMPLE_STACK,
      stackHash: '12345',
      includeSourceContext: false,
    });
    expect(withoutCtx.status).toBe('ok');
    expect(withoutCtx.topFile).toBe('src/checkout.ts');
    expect(withoutCtx.topLine).toBe(5);
    expect(withoutCtx.resolvedStack).toContain('src/checkout.ts:5:');
    expect(withoutCtx.sourceContext).toBeUndefined();
    expect(readMap).toHaveBeenCalledTimes(1);

    const withCtx = await sym.symbolicate({
      rawStack: SAMPLE_STACK,
      stackHash: '12345',
      includeSourceContext: true,
    });
    expect(readMap).toHaveBeenCalledTimes(1); // LRU hit
    expect(withCtx.sourceContext).toBeDefined();
    expect(withCtx.sourceContext!.length).toBeGreaterThanOrEqual(3);
    expect(withCtx.sourceContext!.length).toBeLessThanOrEqual(5);
    expect(withCtx.sourceContext!.some((l) => l.highlight && l.line === 5 && l.text.includes('invalid amount'))).toBe(true);

    // Missing map degrades safely
    const missing = await sym.symbolicate({
      rawStack: 'Error: x\n    at a (https://code.example.test/projects/shop/@acme/other@1.0.0/x/component.js:1:1)',
      stackHash: '999',
      includeSourceContext: true,
    });
    expect(missing.status).toBe('missing_map');
    expect(missing.resolvedStack).toContain('@acme/other@1.0.0/x/component.js:1:1');
    expect(missing.sourceContext).toBeUndefined();

    // Corrupted map degrades safely
    const corruptSym = new SourceMapSymbolicator({ readMap: () => Promise.resolve('{not valid json') });
    const invalid = await corruptSym.symbolicate({ rawStack: SAMPLE_STACK, stackHash: '888', includeSourceContext: true });
    expect(invalid.status).toBe('invalid_map');
    expect(invalid.resolvedStack).toBe(SAMPLE_STACK);
    expect(invalid.sourceContext).toBeUndefined();
  });

  it('reads maps through the host, isolates project caches and never sends stacks or persists source text', async () => {
    const secret = 's'.repeat(40);
    const requests: Request[] = [];
    const readProjectMap: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      const url = new URL(request.url);
      if (url.searchParams.get('projectId') === 'proj_shop') return new Response(SAMPLE_MAP);
      return new Response(null, { status: 404 });
    };

    // Background worker sweep against MemoryTelemetryStore
    const store = new MemoryTelemetryStore();
    await store.writeBatch([makeErrorEvent('proj_shop'), makeErrorEvent('proj_other')]);
    const worker = new TelemetrySymbolicationWorker({
      store,
      endpointUrl: 'https://api.test/v1/internal/source-map',
      secret,
      intervalMs: 0,
      fetchImpl: readProjectMap,
    });
    const processed = await worker.runOnce();
    expect(processed).toBe(2);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.method).toBe('GET');
      expect(request.redirect).toBe('error');
      expect(request.body).toBeNull();
      expect(request.headers.get('authorization')).toBe('Bearer ' + secret);
      const url = new URL(request.url);
      expect(url.origin + url.pathname).toBe('https://api.test/v1/internal/source-map');
      expect(url.searchParams.get('artifact')).toBe('@acme/shop@1.0.0/checkout/checkout.component.js.map');
      expect(url.searchParams.size).toBe(2);
    }

    // proj_shop resolved; proj_other isolated (cannot read proj_shop's .map!)
    const shopRes = await store.query({ projectId: 'proj_shop' });
    expect(shopRes.events[0].symbolicated?.status).toBe('ok');
    expect(shopRes.events[0].symbolicated?.topFile).toBe('src/checkout.ts');
    expect(shopRes.events[0].symbolicated?.sourceContext).toBeUndefined();
    expect(JSON.stringify(shopRes)).not.toContain('chargeCard(amount');

    const otherRes = await store.query({ projectId: 'proj_other' });
    expect(otherRes.events[0].symbolicated?.status).toBe('missing_map');
    expect(computeStackHash({ tileBrand: 'a', tileName: 'b', tileVersion: '1', tileSide: 'c', rawStack: 'x' })).toMatch(/^\d+$/);
    worker.close();
  });
  it('resolves a fresh stack once for a multi-widget query and writes the result through', async () => {
    const fetchImpl = vi.fn(async () => new Response(SAMPLE_MAP));
    const store = new MemoryTelemetryStore();
    const controller = new TelemetryIngestController({
      store, secret: 'ingest-test', flushIntervalMs: 0,
      symbolicateEndpointUrl: 'https://api.test/v1/internal/source-map',
      symbolicateSecret: 'private-test', symbolicateIntervalMs: 0, fetchImpl,
    });
    try {
      const event = { ...makeErrorEvent(), ts: new Date(Date.now() - 3000).toISOString() };
      await store.writeBatch([event]);
      const request = new Request('https://collector.test/v1/palette/query', {
        headers: { [INGEST_SECRET_HEADER]: 'ingest-test', 'x-mosetta-project-id': event.projectId },
        method: 'POST',
        body: JSON.stringify({ queries: [{ id: 'events', q: '' }, { id: 'errors', q: 'level=error' }] }),
      });
      const response = await controller.handle(request);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.results).toHaveLength(2);
      for (const result of body.results) {
        expect(result.dataset.rows[0].symbolicated.topFile).toBe('src/checkout.ts');
      }
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(body)).not.toContain('chargeCard(amount');
      const stored = await store.query({ projectId: event.projectId });
      expect(stored.events[0].symbolicated?.status).toBe('ok');
      expect(stored.events[0].symbolicated?.sourceContext).toBeUndefined();
    } finally {
      await controller.close();
    }
  });

  it('retries failed host reads without caching authentication failures as missing maps', async () => {
    const store = new MemoryTelemetryStore();
    await store.writeBatch([makeErrorEvent()]);
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(SAMPLE_MAP));
    const worker = new TelemetrySymbolicationWorker({
      store, endpointUrl: 'https://api.test/v1/internal/source-map', secret: 'private-test', intervalMs: 0, fetchImpl,
    });
    expect(await worker.runOnce()).toBe(0);
    expect(await worker.runOnce()).toBe(1);
    expect(await worker.runOnce()).toBe(0);
    worker.close();
  });
});
