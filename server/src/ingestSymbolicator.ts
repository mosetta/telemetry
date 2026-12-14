import { SourceMapClient } from './sourceMapClient';
import type {
  ISymbolicatedStackRecord, ITelemetryEvent, ITelemetryStore, IUnsymbolicatedStack,
} from './types';

export function filterSymbolicatedRecords(raw: unknown): ISymbolicatedStackRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((r): r is ISymbolicatedStackRecord => Boolean(
    r && typeof r === 'object'
    && typeof (r as ISymbolicatedStackRecord).projectId === 'string'
    && typeof (r as ISymbolicatedStackRecord).stackHash === 'string',
  )).slice(0, 100);
}

export interface ISymbolicationWorkerOptions {
  readonly store: ITelemetryStore;
  readonly endpointUrl: string;
  readonly secret: string;
  /** Interval in ms between periodic background symbolication sweeps (default 60_000). */
  readonly intervalMs?: number;
  /** Number of new unique error stacks that immediately trigger a background sweep (default 20). */
  readonly batchThreshold?: number;
  /** Maximum stacks per background sweep (default 50). */
  readonly maxBatchSize?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Runs source map lookups in the collector. Only project and artifact identifiers leave the process.
 * Persisted records contain frame locations without source contents or raw stack fields.
 */
export class TelemetrySymbolicationWorker {
  private readonly store: ITelemetryStore;

  private readonly maps: SourceMapClient;

  private readonly batchThreshold: number;

  private readonly maxBatchSize: number;

  private readonly pendingKeys = new Set<string>();

  private timer: ReturnType<typeof setInterval> | null = null;

  private running = false;

  constructor(options: ISymbolicationWorkerOptions) {
    this.store = options.store;
    this.maps = new SourceMapClient(options.endpointUrl.trim(), options.secret.trim(), (options.fetchImpl ?? fetch).bind(globalThis));
    this.batchThreshold = Math.max(1, options.batchThreshold ?? 20);
    this.maxBatchSize = Math.max(1, Math.min(100, options.maxBatchSize ?? 50));

    const intervalMs = options.intervalMs ?? 60_000;
    if (intervalMs > 0) {
      this.timer = setInterval(() => {
        void this.runOnce();
      }, intervalMs);
      (this.timer as unknown as { unref?: () => void }).unref?.();
    }
  }

  /** Tracks newly ingested error stacks and triggers a non-blocking sweep once threshold is met. */
  observeEvents(events: readonly ITelemetryEvent[]): void {
    for (const ev of events) {
      const stack = typeof ev.attrs.stack === 'string' ? ev.attrs.stack.trim() : '';
      if (!stack || !ev.projectId) continue;
      const key = `${ev.projectId}|${ev.tileBrand}|${ev.tileName}|${ev.tileVersion}|${ev.tileSide}|${stack.slice(0, 120)}`;
      this.pendingKeys.add(key);
      if (this.pendingKeys.size >= this.batchThreshold) break;
    }
    if (this.pendingKeys.size >= this.batchThreshold) {
      void this.runOnce();
    }
  }

  /** Fresh events may be read before the next background sweep. Resolve each distinct stack once. */
  async resolveEvents(projectId: string, events: readonly ITelemetryEvent[], signal: AbortSignal): Promise<readonly ITelemetryEvent[]> {
    const inputs = new Map<string, IUnsymbolicatedStack>();
    for (const event of events) {
      if (inputs.size >= this.maxBatchSize) break;
      const { stackHash, attrs, symbolicated, tileBrand, tileName, tileVersion, tileSide } = event;
      if (!stackHash || symbolicated || event.projectId !== projectId || typeof attrs.stack !== 'string') continue;
      inputs.set(stackHash, { projectId, stackHash, tileBrand, tileName, tileVersion, tileSide, rawStack: attrs.stack });
    }
    if (!inputs.size) return events;
    const records = await this.maps.resolve([...inputs.values()], signal);
    const byHash = new Map(records.map(record => [record.stackHash, record]));
    if (records.length) {
      try {
        await this.store.writeSymbolicatedStacks?.(records);
      } catch {
        // A failed cache write is retried by the next background sweep.
      }
    }
    return events.map(event => {
      const record = event.projectId === projectId && event.stackHash && byHash.get(event.stackHash);
      if (!record) return event;
      const { projectId: _, tileBrand, tileName, tileSide, tileVersion, symbolicatedAt, ...frames } = record;
      return { ...event, symbolicated: { ...frames, symbolicatedAt: symbolicatedAt ?? new Date().toISOString() } };
    });
  }

  /** Sweeps unresolved stacks and persists only metadata. */
  async runOnce(): Promise<number> {
    if (this.running || !this.store.listUnsymbolicatedStacks || !this.store.writeSymbolicatedStacks) {
      return 0;
    }
    this.running = true;
    this.pendingKeys.clear();
    try {
      const items = await this.store.listUnsymbolicatedStacks(this.maxBatchSize);
      if (items.length === 0) return 0;
      const records = await this.maps.resolve(items, AbortSignal.timeout(15_000));
      if (records.length > 0) {
        await this.store.writeSymbolicatedStacks(records);
      }
      return records.length;
    } catch {
      // safe: background symbolication is best-effort and never blocks ingest or crashes the collector
      return 0;
    } finally {
      this.running = false;
    }
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
