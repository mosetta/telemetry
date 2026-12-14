import { TelemetrySchemaValidator } from '../../server/src/schema';

export const telemetryQueryRunEvent = TelemetrySchemaValidator.defineEvent({
  name: 'telemetry.query.run',
  stage: 'action',
  description: 'A user ran a telemetry query or a batch in the palette.',
  fields: {
    batchSize: {
      type: 'number',
      description: 'Number of queries sent to the collector.',
    },
  },
});

export const telemetryEvents = TelemetrySchemaValidator.defineEvents([telemetryQueryRunEvent]);
