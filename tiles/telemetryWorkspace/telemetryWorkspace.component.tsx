/**
 * @ui-surface workbench.telemetry-workspace — Project telemetry navigation
 * @ui-case workbench.telemetry-workspace.views — Health links to Explorer, alerts and dashboards
 */
import { defineComponentSide, useIsPreviewMode, useRoute } from '@mosetta/react';
import type { ReactElement } from 'react';
import { useProjectInfo } from '../workbench/projectInfo';
import { useSelectedScope } from '../workbench/selectedScope';
import { WorkbenchAddress } from '../workbench/workbenchAddress';
import { TelemetryPipeline } from '../telemetryPipeline/telemetryPipeline.component';
import { TelemetryContext, useProjectTelemetry } from './telemetryPort';
import { TelemetryWorkspace } from './telemetryWorkspace';

function Workspace(): ReactElement {
  const route = useRoute();
  const project = useProjectInfo();
  const scopeId = useSelectedScope();
  const port = useProjectTelemetry();
  const path = route?.path ?? '/workbench/telemetry';
  const base = WorkbenchAddress.basePathOf(route?.pattern ?? null, path);
  const search = new URLSearchParams(route?.search ?? '');
  const section = path.split('/').at(-1);
  return (
    <TelemetryContext.Provider value={port}>
      <TelemetryWorkspace project={project}
                          location={{ base, scopeId }}
                          search={search}
                          section={section === 'events' || section === 'metrics' || section === 'catalog' ? section : undefined} />
    </TelemetryContext.Provider>
  );
}

function TelemetryPage(): ReactElement {
  return useIsPreviewMode() ? <TelemetryPipeline /> : <Workspace />;
}

export default defineComponentSide({
  Component: TelemetryPage,
  defaultSettings() { return {}; },
});
