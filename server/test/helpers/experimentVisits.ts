import { TelemetrySanitizer } from '../../src/sanitize';
import type { ITelemetryEvent, ITelemetryEventInput } from '../../src/types';

export const SPLIT = '@mosetta/experiments:pricing_split';
export const HERO = '@mosetta/experiments:hero_text';
export const PRICE = '@mosetta/experiments:price_note';
export const GOAL = 'checkout.completed';
export const PROJECT = 'shop';
const MINUTE = 60_000;

/** Synthetic visits: A converts 125 → 36, B 110 → 55. QA visits, early goals and a foreign project must not count. */
export function experimentVisits(nowMs: number): ITelemetryEvent[] {
  const events: ITelemetryEvent[] = [];
  const event = (minutesAgo: number, input: ITelemetryEventInput): void => {
    const at = nowMs - minutesAgo * MINUTE;
    const normalized = TelemetrySanitizer.normalizeEvent({
      projectId: PROJECT, stage: 'route', route: '/pricing', pageId: 'pricing', ts: new Date(at).toISOString(), ...input,
    }, {}, at);
    if (normalized) events.push(normalized);
  };
  const visit = (input: {
    readonly experiment: string; readonly branch: string; readonly visitor: string; readonly at: number;
    readonly converts?: boolean; readonly preview?: boolean; readonly projectId?: string;
  }): void => {
    const { experiment, branch, visitor, at, converts, preview, projectId } = input;
    const attrs = {
      experiments: JSON.stringify({ [experiment]: branch }), experiment, branch, ...(preview ? { experimentsPreview: true } : {}),
    };
    const scope = { visitorHash: visitor, attrs, ...(projectId ? { projectId } : {}) };
    event(at, { name: 'exposure', ...scope });
    if (converts) event(at - 1, { name: GOAL, stage: 'client', ...scope });
  };
  for (let index = 1; index <= 120; index++) {
    const at = 600 - (index % 300);
    visit({ experiment: SPLIT, branch: 'A', visitor: 'v-a-' + index, at, converts: index <= 36 });
    if (index <= 30) visit({ experiment: SPLIT, branch: 'A', visitor: 'v-a-' + index, at: at - 5 });
  }
  for (let index = 1; index <= 110; index++) {
    visit({ experiment: SPLIT, branch: 'B', visitor: 'v-b-' + index, at: 700 - (index % 300), converts: index <= 55 });
  }
  for (let index = 1; index <= 5; index++) {
    visit({ experiment: SPLIT, branch: 'A', visitor: 'qa-a-' + index, at: 200 + index, converts: index <= 2, preview: true });
  }
  for (let index = 1; index <= 3; index++) {
    visit({ experiment: SPLIT, branch: 'B', visitor: 'qa-b-' + index, at: 210 + index, converts: true, preview: true });
  }
  for (let index = 1; index <= 40; index++) event(300 + index, { name: GOAL, stage: 'client', visitorHash: 'v-x-' + index });
  for (let index = 1; index <= 5; index++) {
    // A goal before the first exposure never counts as a conversion.
    event(500, { name: GOAL, stage: 'client', visitorHash: 'v-a-late-' + index });
    visit({ experiment: SPLIT, branch: 'A', visitor: 'v-a-late-' + index, at: 490 });
  }
  for (let index = 1; index <= 3; index++) {
    visit({ experiment: HERO, branch: 'A', visitor: 'v-hero-' + index, at: 100 + index, converts: true });
  }
  for (let index = 1; index <= 500; index++) {
    visit({ experiment: SPLIT, branch: 'A', visitor: 'v-other-' + index, at: 400, converts: true, projectId: 'other-shop' });
  }
  return events;
}
