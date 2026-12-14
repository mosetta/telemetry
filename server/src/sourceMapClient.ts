import { TelemetryStorageError } from './errors';
import { SourceMapSymbolicator } from './symbolicate';
import type { ISymbolicatedStackRecord, IUnsymbolicatedStack } from './types';

const MAP_LIMIT = 8 * 1024 * 1024;

/** The collector fetches immutable maps from one configured host. Stack frame URLs are never fetched. */
export class SourceMapClient {
  constructor(
    private readonly endpoint: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch,
  ) {}

  async read(projectId: string, key: string, signal: AbortSignal): Promise<string | null> {
    const url = new URL(this.endpoint);
    url.searchParams.set('projectId', projectId);
    url.searchParams.set('artifact', key);
    const response = await this.fetchImpl(url, {
      method: 'GET', redirect: 'error', signal,
      headers: { authorization: `Bearer ${this.token}` },
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) return null;
      throw TelemetryStorageError.remoteRead('Source map request failed', response.status);
    }
    const reader = response.body?.getReader();
    if (!reader) return null;
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAP_LIMIT) {
        await reader.cancel();
        throw TelemetryStorageError.remoteRead('Source map exceeds size limit', 413);
      }
      text += decoder.decode(value, { stream: true });
    }
  }

  /** Resolve a bounded batch. Keep parsed maps scoped to one project and one operation. */
  async resolve(
    items: readonly IUnsymbolicatedStack[],
    signal: AbortSignal,
  ): Promise<ISymbolicatedStackRecord[]> {
    const records: ISymbolicatedStackRecord[] = [];
    let remaining = 50;
    for (const [projectId, group] of Map.groupBy(items, item => item.projectId)) {
      let unavailable = false;
      const symbolicator = new SourceMapSymbolicator({
        maxEntries: 4,
        readMap: async key => {
          try {
            if (--remaining < 0 || signal.aborted) {
              unavailable = true;
              return null;
            }
            return await this.read(projectId, key, signal);
          } catch {
            // Retry temporary failures in a later sweep. Never persist them as a missing map.
            unavailable = true;
            return null;
          }
        },
      });
      for (const item of group) {
        if (unavailable || signal.aborted) break;
        const { rawStack, ...metadata } = item;
        const resolved = await symbolicator.symbolicate({ ...metadata, rawStack, includeSourceContext: false });
        if (!unavailable) records.push({ ...metadata, ...resolved });
      }
    }
    return records;
  }
}
