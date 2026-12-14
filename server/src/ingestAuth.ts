import { timingSafeEqual } from 'node:crypto';

export const INGEST_SECRET_HEADER = 'x-mosetta-ingest-secret';

/** Only the trusted host has the collector credential. */
export class TelemetryIngestAuth {
  private readonly secret: Buffer;

  constructor(secret: string) {
    this.secret = Buffer.from(secret);
  }

  isServerAuthorized(request: Request): boolean {
    const provided = Buffer.from(request.headers.get(INGEST_SECRET_HEADER) ?? '');
    return provided.length > 0 && provided.length === this.secret.length && timingSafeEqual(provided, this.secret);
  }
}
