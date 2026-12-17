import { describe, expect, it } from 'vitest';
import { TelemetryIngestBuffer } from '../src/ingestBuffer';
import { MemoryTelemetryStore } from '../src/memory';
import {
  EXPERIMENT_RESULTS_POINT, MIN_CONVERSIONS, MIN_EXPOSED_VISITORS,
  TelemetryQueryEngine, TelemetryQueryParser, experimentResultsQueries, foldExperimentResults,
} from '../src/query';
import type {
  IExperimentBranchResult, IExperimentResultsQuery, ITelemetryDatasetMeta, ITelemetryMqlBatchItem, ITelemetryMqlBatchResult,
} from '../src/query';
import { compareBranches } from '../src/query';
import { GOAL, HERO, PRICE, PROJECT, SPLIT, experimentVisits } from './helpers/experimentVisits';

const NOW = Date.now();
const ab = { reference: SPLIT, branches: ['A', 'B'] };
const meta: ITelemetryDatasetMeta = { source: 'raw', from: '2026-12-16T00:00:00.000Z', to: '2026-12-17T00:00:00.000Z', warnings: [] };

async function read(store: MemoryTelemetryStore, query: IExperimentResultsQuery, projectId = PROJECT) {
  const batches = await Promise.all(experimentResultsQueries(query).map((queries) =>
    TelemetryQueryEngine.runBatch(store, { projectId, queries, nowMs: NOW })));
  return foldExperimentResults(query, batches);
}

function stores(): { mine: MemoryTelemetryStore; theirs: MemoryTelemetryStore } {
  const mine = new MemoryTelemetryStore(5000);
  const theirs = new MemoryTelemetryStore(5000);
  const events = experimentVisits(NOW);
  void mine.writeBatch(events.filter((event) => event.projectId === PROJECT));
  void theirs.writeBatch(events.filter((event) => event.projectId !== PROJECT));
  return { mine, theirs };
}

/** A folded table from hand-written datasets, for the sample thresholds. */
function folded(branches: readonly IExperimentBranchResult[], goal?: string) {
  const query: IExperimentResultsQuery = {
    window: '24h', experiments: [{ reference: SPLIT, branches: branches.map(({ branch }) => branch) }], ...(goal ? { goal } : {}),
  };
  const table = { kind: 'table' as const, columns: [], totalEvents: 0, query: '', meta };
  const funnel = (count: number) => ({ kind: 'funnel' as const, columns: [], totalEvents: 0, query: '', meta, rows: [{ step: 1, count }, { step: 2, count }] });
  const batch: ITelemetryMqlBatchResult = { results: [
    { id: 'goals', dataset: { ...table, rows: [] } },
    { id: 'shown0', dataset: { ...table, rows: branches.map(({ branch, exposures, visitors }) => ({ 'data.branch': branch, count: exposures, visitors })) } },
    ...branches.map(({ branch, conversions }, index) => ({
      id: `goal0_${index}`, dataset: funnel(conversions ?? 0),
    })),
  ] };
  return foldExperimentResults(query, [batch]).results[0];
}

describe('experiment results over MQL', () => {
  it('builds queries the parser accepts and splits them into batches of at most twelve', () => {
    const query: IExperimentResultsQuery = {
      window: '14d', goal: GOAL, experiments: Array.from({ length: 5 }, (_, index) => ({ reference: '@acme/ab:test_' + index, branches: ['A', 'B', 'C'] })),
    };
    const batches = experimentResultsQueries(query);
    expect(batches.map((batch) => batch.length)).toEqual([12, 9]);
    const all = batches.flat();
    for (const item of all) expect(TelemetryQueryParser.parse(item.q, { nowMs: NOW })).toMatchObject({ ok: true });
    expect(all.map(({ id }) => id)).toEqual(['goals', 'shown0', 'goal0_0', 'goal0_1', 'goal0_2', 'shown1', 'goal1_0', 'goal1_1', 'goal1_2', 'shown2', 'goal2_0', 'goal2_1',
      'goal2_2', 'shown3', 'goal3_0', 'goal3_1', 'goal3_2', 'shown4', 'goal4_0', 'goal4_1', 'goal4_2']);
    expect(all[0]!.q).toBe('last=14d not has:experimentsPreview | stats count by name | sort count desc | limit 60');
    expect(all[1]!.q).toBe('last=14d event=exposure and attrs.experiment="@acme/ab:test_0" and not has:experimentsPreview | stats count, visitors by attrs.branch');
    expect(all[2]!.q).toBe('last=14d (event=exposure and attrs.experiment="@acme/ab:test_0" and not has:experimentsPreview and attrs.branch="A") or event="checkout.completed"'
      + ' | funnel (event=exposure and attrs.experiment="@acme/ab:test_0" and not has:experimentsPreview and attrs.branch="A") -> (event="checkout.completed")');
    expect(experimentResultsQueries({ window: '24h', experiments: [ab] }).map((batch) => batch.map(({ id }) => id))).toEqual([['goals', 'shown0']]);
  });

  it('counts real exposures and conversions per branch and compares A with B', async () => {
    const table = await read(stores().mine, {
      window: '24h', goal: GOAL, experiments: [ab, { reference: HERO, branches: ['A', 'B'] }, { reference: PRICE, branches: ['A', 'B'] }],
    });
    expect(table).toMatchObject({ window: '24h', goal: GOAL, goals: ['exposure', GOAL], warnings: [] });
    expect(table.from).toBe(new Date(NOW - 24 * 3_600_000).toISOString());
    expect(table.results[0]).toEqual({
      reference: SPLIT, status: 'ok',
      // 120 visitors of A plus five who converted before their exposure, and a second show for thirty.
      branches: [
        { branch: 'A', exposures: 155, visitors: 125, conversions: 36 },
        { branch: 'B', exposures: 110, visitors: 110, conversions: 55 },
      ],
      comparison: { baseline: 'A', candidate: 'B', liftPp: 21.2, significant: true },
    });
    expect(table.results[1]).toMatchObject({ reference: HERO, status: 'low-sample' });
    expect(table.results[1]!.branches).toEqual([
      { branch: 'A', exposures: 3, visitors: 3, conversions: 3 }, { branch: 'B', exposures: 0, visitors: 0, conversions: 0 },
    ]);
    expect(table.results[2]).toMatchObject({ reference: PRICE, status: 'no-data' });
    expect(table.results[2]!.branches).toEqual([
      { branch: 'A', exposures: 0, visitors: 0, conversions: 0 }, { branch: 'B', exposures: 0, visitors: 0, conversions: 0 },
    ]);
  });

  it('reports exposures only until a goal is chosen', async () => {
    const table = await read(stores().mine, { window: '7d', experiments: [ab] });
    expect(table).not.toHaveProperty('goal');
    expect(table.results[0]).toMatchObject({
      status: 'ok', branches: [{ branch: 'A', exposures: 155, visitors: 125, conversions: null }, { branch: 'B', exposures: 110, visitors: 110, conversions: null }],
    });
    expect(table.results[0]).not.toHaveProperty('comparison');
  });

  it('calls a sample small below either bar and never without exposures', () => {
    const branch = (name: string, visitors: number, conversions: number | null): IExperimentBranchResult =>
      ({ branch: name, exposures: visitors, visitors, conversions });
    expect(MIN_EXPOSED_VISITORS).toBe(100);
    expect(MIN_CONVERSIONS).toBe(30);
    expect(folded([branch('A', 150, null)]).status).toBe('ok');
    expect(folded([branch('A', 99, null)]).status).toBe('low-sample');
    expect(folded([branch('A', 0, null)]).status).toBe('no-data');
    expect(folded([branch('A', 150, 40), branch('B', 150, 40)], GOAL).status).toBe('ok');
    expect(folded([branch('A', 150, 40), branch('B', 150, 29)], GOAL).status).toBe('low-sample');
    expect(folded([branch('A', 150, 40), branch('B', 99, 40)], GOAL).status).toBe('low-sample');
    expect(folded([branch('B', 150, 40)], GOAL).branches).toEqual([{ branch: 'B', exposures: 150, visitors: 150, conversions: 40 }]);
    expect(folded([branch('A', 150, 40), branch('B', 150, 40)], GOAL).comparison).toMatchObject({ significant: false, liftPp: 0 });
  });

  it('measures a difference only between branches somebody reached', () => {
    const branch = (name: string, visitors: number, conversions: number | null): IExperimentBranchResult =>
      ({ branch: name, exposures: visitors, visitors, conversions });
    expect(compareBranches(branch('A', 0, 0), branch('B', 10, 5))).toBeUndefined();
    expect(compareBranches(branch('A', 10, 1), branch('B', 10, 2))).toMatchObject({ significant: false, liftPp: 10 });
    expect(compareBranches(branch('A', 1000, 100), branch('B', 1000, 160))).toMatchObject({ significant: true, liftPp: 6 });
    expect(compareBranches(branch('A', 10, 1), branch('B', 10, null))).toBeUndefined();
  });

  it('never reads another project and says so when a query fails', async () => {
    const query: IExperimentResultsQuery = { window: '24h', goal: GOAL, experiments: [ab] };
    const table = await read(stores().theirs, query, 'other-shop');
    expect(table.results[0]).toMatchObject({ status: 'ok' });
    expect(table.results[0]!.branches).toEqual([
      { branch: 'A', exposures: 500, visitors: 500, conversions: 500 }, { branch: 'B', exposures: 0, visitors: 0, conversions: 0 },
    ]);
    expect(table.goals).toEqual([GOAL, 'exposure']);
    const broken: ITelemetryMqlBatchResult = {
      results: [{ id: 'shown0', error: { code: 'TELEMETRY_BACKEND_ERROR', message: 'ClickHouse is away' } }],
    };
    const failed = foldExperimentResults(query, [broken]);
    expect(failed.results[0]).toEqual({ reference: SPLIT, status: 'unavailable', branches: [] });
    expect(failed).toMatchObject({ warnings: ['shown0: ClickHouse is away'], from: '', goals: [] });
  });

  it('keeps the host experiment tags when a declared event drops undeclared attrs', () => {
    const buffer = new TelemetryIngestBuffer({ store: new MemoryTelemetryStore(), flushIntervalMs: 0, flushBatchSize: 10, maxBufferSize: 100 });
    buffer.setProjectSchema(PROJECT, [{ name: 'cta.click', fields: { cta: { type: 'string' } } }]);
    const tagged = { name: 'cta.click', projectId: PROJECT, attrs: { cta: 'buy', secret: 'x', experiments: '{"@acme/ab:pricing":"B"}', experimentsPreview: true } };
    expect(buffer.applyProjectSchema(tagged as never).attrs).toEqual({ experiments: '{"@acme/ab:pricing":"B"}', experimentsPreview: true, cta: 'buy' });
    expect(buffer.applyProjectSchema({ ...tagged, attrs: { cta: 'buy', experiments: 5, experimentsPreview: 'yes' } } as never).attrs).toEqual({ cta: 'buy' });
    const undeclared: unknown = { ...tagged, name: 'undeclared' };
    expect(buffer.applyProjectSchema(undeclared as never)).toBe(undeclared);
    expect(EXPERIMENT_RESULTS_POINT).toBe('mosetta.experiment-results');
  });

  it('lets the live MQL of the table be reused by hand', async () => {
    const item: ITelemetryMqlBatchItem = {
      id: 'by-branch', q: 'last=24h event=exposure and attrs.experiment="@mosetta/experiments:hero_text" and not has:experimentsPreview | stats count, visitors by attrs.branch',
    };
    const { results } = await TelemetryQueryEngine.runBatch(stores().mine, { projectId: PROJECT, queries: [item], nowMs: NOW });
    expect(results[0]).toMatchObject({ dataset: { kind: 'table', rows: [{ 'data.branch': 'A', count: 3, visitors: 3 }] } });
  });
});
