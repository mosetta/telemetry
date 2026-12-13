export const SCOPE_PARAM = 'scope';
export const WORKBENCH_NODE_PARAM = 'node';

type TTarget = { view: 'telemetry' } | { view: 'editor'; kind: 'pages'; page: string; revision?: number };

export class WorkbenchAddress {
  static scopeHref(href: string, scopeId: string): string {
    const url = new URL(href, 'https://workbench.invalid');
    if (scopeId === 'common') url.searchParams.delete(SCOPE_PARAM);
    else url.searchParams.set(SCOPE_PARAM, scopeId);
    return `${url.pathname}${url.search}${url.hash}`;
  }

  static basePathOf(pattern: string | null, pathname: string): string {
    return (pattern ?? pathname).split('/telemetry')[0] || '/';
  }

  static pathOfView(base: string, view: TTarget): { pathname: string; version: Record<string, string> } {
    const root = base === '/' ? '' : base;
    if (view.view === 'telemetry') return { pathname: root + '/telemetry', version: {} };
    return {
      pathname: root + '/pages/' + encodeURIComponent(view.page),
      version: view.revision ? { rev: String(view.revision) } : {},
    };
  }
}
