import type { ReactElement } from 'react';
import './workbenchPage.css';

function TelemetrySkeleton({ rows }: { readonly rows: number }): ReactElement {
  return (
    <div className="wb-skel__telemetry">
      {Array.from({ length: rows }, (_, idx) => (
        <div className="wb-skel__tel-row"
             key={idx}>
          <span className="wb-skel__bar wb-skel__bar--w24" />
          <span className="wb-skel__bar wb-skel__bar--w65" />
          <span className="wb-skel__bar wb-skel__bar--w18" />
        </div>
      ))}
    </div>
  );
}

export function WorkbenchSkeleton({ label, rows = 4 }: {
  readonly variant: 'telemetry';
  readonly label: string;
  readonly rows?: number;
}): ReactElement {
  return (
    <div role="status"
         aria-busy="true"
         aria-label={label}
         data-test-id="workbench-skeleton">
      <TelemetrySkeleton rows={rows} />
    </div>
  );
}
