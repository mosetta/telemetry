import { readFile } from 'node:fs/promises';

/** The telemetry project's live showcase homepage. */
export async function systemPages({ version, editorVersion, domain = 'mosetta.link' } = {}) {
  const raw = await readFile(new URL('./site-content/home.json', import.meta.url), 'utf8');
  const document = JSON.parse(raw, (key, value) => {
    if ((key === 'reference' || key === 'fallback') && typeof value === 'string') {
      let next = value;
      if (version) {
        next = next.replace(/^@mosetta\/telemetry@\d+\.\d+\.\d+\//, `@mosetta/telemetry@${version}/`);
      }
      if (editorVersion) {
        next = next.replace(/^@mosetta\/editor@\d+\.\d+\.\d+\//, `@mosetta/editor@${editorVersion}/`);
      }
      return next;
    }
    if (key === 'cabinetOrigin' && typeof value === 'string') return `https://platform.${domain}`;
    if (key === 'projectOrigin' && typeof value === 'string') return `https://telemetry.${domain}`;
    return value;
  });
  return [{ kind: 'pages', name: 'home', document }];
}
