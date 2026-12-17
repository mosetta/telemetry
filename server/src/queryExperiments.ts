import { EXPERIMENTS_PREVIEW_ATTR } from './experiments';
import { quoteTelemetryValue } from './queryHealth';
import { QUERY_MAX_BATCH_SIZE } from './queryMqlTypes';
import type { ITelemetryMqlBatchItem, ITelemetryMqlBatchResult, TTelemetryDataset } from './queryMqlTypes';

/** Data extension point this palette answers with exposures and conversions per experiment branch. */
export const EXPERIMENT_RESULTS_POINT = 'mosetta.experiment-results';
/** Raw events are the only source that keeps attributes; they are kept for 14 days. */
export const EXPERIMENT_RESULT_WINDOWS = ['24h', '7d', '14d'] as const;
/** Below either limit a result reports a small sample instead of suggesting a leader. */
export const MIN_EXPOSED_VISITORS = 100;
export const MIN_CONVERSIONS = 30;
const GOAL_CHOICES = 60;
// The host sets this attr on every event of a QA visit. Only the live sample is measured.
const LIVE_SAMPLE = `not has:${EXPERIMENTS_PREVIEW_ATTR}`;

export type TExperimentWindow = (typeof EXPERIMENT_RESULT_WINDOWS)[number];
export type TExperimentStatus = 'ok' | 'low-sample' | 'no-data' | 'unavailable';

export interface IExperimentTarget {
  /** Qualified experiment reference, for example `@mosetta/experiments:pricing_split`. */
  readonly reference: string;
  readonly branches: readonly string[];
}

export interface IExperimentResultsQuery {
  readonly window: TExperimentWindow;
  /** Event a visitor fires after an exposure. Without it only exposures are reported. */
  readonly goal?: string;
  readonly experiments: readonly IExperimentTarget[];
}

export interface IExperimentBranchResult {
  readonly branch: string;
  /** How often a page with this branch was shown. */
  readonly exposures: number;
  /** Daily visitors among those exposures. */
  readonly visitors: number;
  /** Exposed visitors who fired the goal later. Null without a goal. */
  readonly conversions: number | null;
}

export interface IExperimentComparison {
  readonly baseline: string;
  readonly candidate: string;
  /** Percentage points the candidate converts above the baseline. Null when nobody was exposed. */
  readonly liftPp: number | null;
  /** Two-sided 95% test. Null when the difference cannot be measured. */
  readonly significant: boolean | null;
}

export interface IExperimentResult {
  readonly reference: string;
  readonly status: TExperimentStatus;
  readonly branches: readonly IExperimentBranchResult[];
  readonly comparison?: IExperimentComparison;
}

export interface IExperimentResults {
  readonly window: TExperimentWindow;
  readonly from: string;
  readonly to: string;
  readonly goal?: string;
  /** Event names recorded in the live sample, most frequent first. */
  readonly goals: readonly string[];
  readonly results: readonly IExperimentResult[];
  readonly warnings: readonly string[];
}

function chunks<T>(items: readonly T[], size: number): readonly (readonly T[])[] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

function shownOf(reference: string): string {
  return `event=exposure and attrs.experiment=${quoteTelemetryValue(reference)} and ${LIVE_SAMPLE}`;
}

/** Batches of at most twelve queries: the goal names, exposures by branch and, for a goal, a funnel per branch. */
export function experimentResultsQueries(query: IExperimentResultsQuery): readonly (readonly ITelemetryMqlBatchItem[])[] {
  const items: ITelemetryMqlBatchItem[] = [{
    id: 'goals', q: `last=${query.window} ${LIVE_SAMPLE} | stats count by name | sort count desc | limit ${GOAL_CHOICES}`,
  }];
  query.experiments.forEach(({ reference, branches }, index) => {
    const shown = shownOf(reference);
    items.push({ id: `shown${index}`, q: `last=${query.window} ${shown} | stats count, visitors by attrs.branch` });
    if (!query.goal) return;
    const goal = `event=${quoteTelemetryValue(query.goal)}`;
    branches.forEach((branch, at) => {
      const cohort = `${shown} and attrs.branch=${quoteTelemetryValue(branch)}`;
      items.push({ id: `goal${index}_${at}`, q: `last=${query.window} (${cohort}) or ${goal} | funnel (${cohort}) -> (${goal})` });
    });
  });
  return chunks(items, QUERY_MAX_BATCH_SIZE);
}

function datasetOf(entries: ReadonlyMap<string, ITelemetryMqlBatchResult['results'][number]>, id: string): TTelemetryDataset | null {
  const entry = entries.get(id);
  return entry && 'dataset' in entry ? entry.dataset : null;
}

function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Two-sided 95% test of two proportions between the two branches of an A/B experiment. */
export function compareBranches(baseline: IExperimentBranchResult, candidate: IExperimentBranchResult): IExperimentComparison | undefined {
  const { visitors: first, conversions: a } = baseline;
  const { visitors: second, conversions: b } = candidate;
  if (!first || !second || a === null || b === null) return undefined;
  const before = a / first;
  const after = b / second;
  const pooled = (a + b) / (first + second);
  const error = Math.sqrt(pooled * (1 - pooled) * (1 / first + 1 / second));
  return {
    baseline: baseline.branch,
    candidate: candidate.branch,
    liftPp: Math.round((after - before) * 10_000) / 100,
    significant: error > 0 ? Math.abs((after - before) / error) > 1.96 : null,
  };
}

function statusOf(branches: readonly IExperimentBranchResult[], goal: string | undefined): TExperimentStatus {
  if (!branches.some(({ exposures }) => exposures > 0)) return 'no-data';
  const thin = ({ visitors, conversions }: IExperimentBranchResult): boolean => visitors > 0
    && (visitors < MIN_EXPOSED_VISITORS || (Boolean(goal) && (conversions ?? 0) < MIN_CONVERSIONS));
  return branches.some(thin) ? 'low-sample' : 'ok';
}

/** Folds the query batches into one table. A failed query leaves its experiment marked, never zeroed. */
export function foldExperimentResults(query: IExperimentResultsQuery, batches: readonly ITelemetryMqlBatchResult[]): IExperimentResults {
  const entries = new Map(batches.flatMap(({ results }) => results.map((entry) => [entry.id, entry] as const)));
  const datasets: TTelemetryDataset[] = [];
  const warnings: string[] = [];
  for (const entry of entries.values()) {
    if ('error' in entry) warnings.push(`${entry.id}: ${entry.error.message}`);
    else {
      datasets.push(entry.dataset);
      warnings.push(...entry.dataset.meta.warnings);
    }
  }
  const goals = datasetOf(entries, 'goals');
  return {
    window: query.window,
    from: datasets[0]?.meta.from ?? '',
    to: datasets[0]?.meta.to ?? '',
    ...(query.goal ? { goal: query.goal } : {}),
    goals: goals?.kind === 'table' ? goals.rows.flatMap(({ event }) => typeof event === 'string' ? [event] : []) : [],
    warnings,
    results: query.experiments.map(({ reference, branches }, index): IExperimentResult => {
      const shown = datasetOf(entries, `shown${index}`);
      if (shown?.kind !== 'table') return { reference, status: 'unavailable', branches: [] };
      const rows = new Map(shown.rows.map((row) => [String(row['data.branch']), row]));
      // A branch that lost its traffic still shows the exposures it collected in the window.
      const order = [...branches, ...[...rows.keys()].filter((branch) => !branches.includes(branch))];
      const result = order.map((branch): IExperimentBranchResult => {
        const funnel = datasetOf(entries, `goal${index}_${branches.indexOf(branch)}`);
        return {
          branch,
          exposures: countOf(rows.get(branch)?.count),
          visitors: countOf(rows.get(branch)?.visitors),
          conversions: query.goal && funnel?.kind === 'funnel' ? countOf(funnel.rows[1]?.count) : null,
        };
      });
      const comparison = query.goal && result[1] ? compareBranches(result[0]!, result[1]) : undefined;
      return { reference, status: statusOf(result, query.goal), branches: result, ...(comparison ? { comparison } : {}) };
    }),
  };
}
