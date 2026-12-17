// The host sets these attrs on every event of a visit whose page runs experiments.
export const EXPERIMENTS_ATTR = 'experiments';
export const EXPERIMENTS_PREVIEW_ATTR = 'experimentsPreview';

/** The host's visit tags of an event, as the host set them. */
export function visitTagsOf(attrs: Readonly<Record<string, unknown>>): Record<string, string | boolean> {
  return {
    ...(typeof attrs[EXPERIMENTS_ATTR] === 'string' ? { [EXPERIMENTS_ATTR]: attrs[EXPERIMENTS_ATTR] as string } : {}),
    ...(attrs[EXPERIMENTS_PREVIEW_ATTR] === true ? { [EXPERIMENTS_PREVIEW_ATTR]: true } : {}),
  };
}
