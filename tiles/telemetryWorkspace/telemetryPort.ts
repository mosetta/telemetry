import { useMemo } from 'react';
import { useServerActionCall } from '@mosetta/react/server-action';
import { TelemetryClient } from '../../src/telemetry/telemetryClient';
import { changeToken, listToken, queryToken, schemaToken, viewsToken } from './telemetryCommon';

export type TTelemetryPort = TelemetryClient;

/** Resolve actions relative to the installed version, including calls from extension tiles. */
export function useTelemetryPort(): TTelemetryPort {
  const schema = useServerActionCall(schemaToken);
  const query = useServerActionCall(queryToken);
  const dashboards = useServerActionCall(listToken);
  const read = useServerActionCall(viewsToken);
  const change = useServerActionCall(changeToken);
  return useMemo(() => new TelemetryClient({ schema, query, dashboards, read, change }), [change, dashboards, query, read, schema]);
}
