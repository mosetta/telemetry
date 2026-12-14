/**
 * @doc Telemetry and end-to-end tracing
 *
 * Read-side event metadata, MQL datasets and management contracts for the telemetry palette.
 * Browser clients send signed beacons to their site host. The collector accepts only server envelopes.
 */
export {
  TelemetryError,
  TelemetryIngestError,
  TelemetryQueryError,
  TelemetryStorageError,
} from './errors';
export type {
  ITelemetryIngestErrorOptions,
  ITelemetryStorageErrorOptions,
  TTelemetryIngestErrorCode,
  TTelemetryStorageErrorCode,
} from './errors';
export type {
  IAggregateColumn,
  IAggregateQuery,
  IAggregateResult,
  IPipelineEdge,
  IPipelineQuery,
  IPipelineResult,
  IPipelineStageNode,
  ISourceContextLine,
  ISymbolicatedFrame,
  ISymbolicatedStack,
  ISymbolicatedStackRecord,
  ITelemetry,
  ITelemetryAttrFilter,
  ITelemetryBatchRequest,
  ITelemetryBatchResult,
  ITelemetryContext,
  ITelemetryEvent,
  ITelemetryEventInput,
  ITelemetryQuery,
  ITelemetryQueryResult,
  ITelemetrySink,
  ITelemetryStore,
  ITelemetryTileContext,
  IUnsymbolicatedStack,
  TSymbolicationStatus,
  TTelemetryAttrValue,
  TTelemetryAttrs,
  TTelemetryKind,
  TTelemetryLevel,
  TTelemetryListener,
  TTelemetryStage,
} from './types';
export { TraceIdGenerator } from '@mosetta/telemetry-core';
export {
  TELEMETRY_MAX_ATTR_BYTES,
  TELEMETRY_MAX_ATTR_KEYS,
  TELEMETRY_MAX_ATTR_STRING,
  TELEMETRY_MAX_MESSAGE,
  TELEMETRY_MAX_NAME,
  TelemetrySanitizer,
} from '@mosetta/telemetry-core';
export type { IErrorFingerprintParts, IExtractedErrorInfo } from '@mosetta/telemetry-core';
export {
  NOOP_TELEMETRY,
  RequestTrace,
  TRACE_ID_HEADER,
  TelemetryHandle,
} from '@mosetta/telemetry-core';
export type { TRequestTraceErrorArgs, TTelemetryLogArgs } from '@mosetta/telemetry-core';
export {
  HOST_TELEMETRY_EVENTS,
  HOST_TELEMETRY_EVENT_TOKENS,
  TelemetryEventToken,
  TelemetrySchemaCatalog,
  TelemetrySchemaValidator,
} from './schema';
export type {
  IDescriptorWithTelemetry,
  IProjectTelemetryCatalog,
  ITelemetryBooleanField,
  ITelemetryCatalogGroup,
  ITelemetryDateField,
  ITelemetryEnumField,
  ITelemetryEventDefinition,
  ITelemetryEventSchema,
  ITelemetryFieldSchema,
  ITelemetryIdField,
  ITelemetryNumberField,
  ITelemetryStringField,
  IValidatedAttrsResult,
  TTelemetryFieldSpec,
  TTelemetryFieldType,
  TTelemetryFieldsDef,
  TTelemetryPayloadOf,
} from './schema';
