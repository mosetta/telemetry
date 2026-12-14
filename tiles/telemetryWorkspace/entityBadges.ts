import type { IActiveTelemetryAlert } from '../../server/src/management';

interface IEntity {
  readonly kind: 'page' | 'block' | 'palette';
  readonly id: string;
  readonly pattern?: string;
  readonly page?: string | null;
  readonly version?: string;
}

export interface IBadgeInput {
  readonly entities: readonly IEntity[];
}

interface IBadge {
  readonly entityId: string;
  readonly label: string;
  readonly tone: 'danger' | 'warn';
  readonly href: string;
}

function matches(target: IEntity, alert: IActiveTelemetryAlert): boolean {
  switch (target.kind) {
    case 'page':
      return alert.pageId === target.id || Boolean(alert.route && alert.route === target.pattern);
    case 'block':
      return alert.nodeId === target.id && (alert.pageId ? alert.pageId === target.page : !alert.route || alert.route === target.pattern);
    case 'palette':
      return alert.tileBrand === target.id && Boolean(alert.tileVersion && alert.tileVersion === target.version);
  }
}

/** Return at most one badge per target, prioritizing critical alerts and higher counts. */
export function entityBadges(input: IBadgeInput, alerts: readonly IActiveTelemetryAlert[]): readonly IBadge[] {
  const ordered = [...alerts].sort((a, b) => a.rule.severity === b.rule.severity
    ? b.value - a.value : a.rule.severity === 'critical' ? -1 : 1);
  return input.entities.flatMap((entity): IBadge[] => {
    const alert = ordered.find((item) => matches(entity, item));
    return alert ? [{
      entityId: entity.id,
      label: String(Number(alert.value.toFixed(2))),
      tone: alert.rule.severity === 'critical' ? 'danger' : 'warn',
      href: alert.href,
    }] : [];
  });
}
