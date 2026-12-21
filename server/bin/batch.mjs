import { normalizeServerBatch } from '../src/ingestBatch.ts';

// The reusable system isolate receives only an authenticated envelope body.
export default {
  async fetch(request) {
    const batch = await normalizeServerBatch(request);
    return batch instanceof Response ? batch : Response.json(batch);
  },
};
