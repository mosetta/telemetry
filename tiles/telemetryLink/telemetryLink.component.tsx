import { defineComponentSide, Link, useExtensionContext, useRoute } from '@mosetta/react';
import type { ReactElement } from 'react';
import { telemetryHref } from '../telemetryWorkspace/telemetryWorkspaceModel';

interface ISidebarContext {
  readonly base: string;
  readonly scopeId: string;
  readonly compact: boolean;
  readonly signedIn: boolean;
  readonly pages: readonly { pattern: string }[];
}

function TelemetryLink(): ReactElement | null {
  const context = useExtensionContext<ISidebarContext>();
  const route = useRoute();
  if (!context?.signedIn) return null;
  const path = telemetryHref({ base: context.base, scopeId: 'common' }, 'health');
  if (!context.pages.some((page) => page.pattern === path)) return null;
  const active = route?.path === path || route?.path?.startsWith(path + '/');
  return (
    <Link className={`workbench__nav-item${active ? ' workbench__nav-item--active' : ''}`}
          data-test-id="workbench-nav-telemetry"
          data-tooltip={context.compact ? 'Telemetry' : undefined}
          aria-current={active ? 'page' : undefined}
          href={telemetryHref(context, 'health')}>
      <span className="workbench__nav-icon">
        <svg viewBox="0 0 16 16"
             aria-hidden="true">
          <path d="M1.8 9.2h2.4l1.6-4.4 2.4 6.6 1.8-4.2h1.6l1.1 2h1.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
                strokeLinejoin="round" />
        </svg>
      </span>
      <span className="workbench__nav-label">Telemetry</span>
    </Link>
  );
}

export default defineComponentSide({
  Component: TelemetryLink,
  extendsSlot: { target: 'workbench.sidebar.links' },
  defaultSettings() { return {}; },
});
