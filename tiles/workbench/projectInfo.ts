import { useEffect, useState } from 'react';
import { useIsPreviewMode } from '@mosetta/react';

export const PROJECT_INFO_PATH = '/__mosetta__/project';

export interface IProjectInfo {
  readonly described: boolean;
  readonly host: string;
  readonly pages: readonly { readonly pattern: string; readonly name: string; readonly rev: number }[];
  readonly may?: readonly { readonly projectId: string; readonly permission: string; readonly scopeId: string }[] | null;
  readonly signedIn?: { readonly via: string } | null;
}

const UNAVAILABLE: IProjectInfo = { described: true, host: '', pages: [] };
export const PREVIEW_PROJECT_INFO: IProjectInfo = {
  described: true,
  host: 'preview', signedIn: { via: 'preview' },
  pages: [{ pattern: '/pricing', name: 'pricing', rev: 2 }],
};

// Reuse the browser shell's in-flight project description across tile bundles.
const KEY = Symbol.for('mosetta.workbench.projectInfo');
type TCache = { described: Promise<IProjectInfo | null> | null };
export class ProjectInfoStore {
  private static holder(): TCache {
    const browser = globalThis as Record<symbol, TCache | undefined>;
    return browser[KEY] ??= { described: null };
  }

  static reset(): void {
    ProjectInfoStore.holder().described = null;
  }

  static describe(): Promise<IProjectInfo | null> {
    return ProjectInfoStore.holder().described ??= fetch(PROJECT_INFO_PATH, { headers: { accept: 'application/json' } })
      .then(async (reply) => {
        if (!reply.ok) return null;
        const body = await reply.json() as Partial<IProjectInfo>;
        if (typeof body.host !== 'string') return null;
        return { ...body, host: body.host, described: true, pages: body.pages ?? [] };
      })
      .catch(() => null);
  }
}

export function useProjectInfo(): IProjectInfo {
  const preview = useIsPreviewMode();
  const [project, setProject] = useState<IProjectInfo>({ ...UNAVAILABLE, described: false });
  useEffect(() => {
    if (preview) return;
    let active = true;
    void ProjectInfoStore.describe().then((info) => { if (active) setProject(info ?? UNAVAILABLE); });
    return () => { active = false; };
  }, [preview]);
  return preview ? PREVIEW_PROJECT_INFO : project;
}

export function projectKey(project: IProjectInfo): string | null {
  return project.signedIn || project.may?.length ? project.host : null;
}

export function useProjectKey(): string | null {
  return projectKey(useProjectInfo());
}
