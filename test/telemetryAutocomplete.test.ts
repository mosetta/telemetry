import { describe, expect, it } from 'vitest';
import { HOST_TELEMETRY_EVENTS, TelemetrySchemaCatalog, TelemetrySchemaValidator } from '../server/src/schema';
import { QueryAutocompleteEngine } from '../src/telemetry/telemetryAutocomplete';
import { RecentQueriesStore } from '../src/telemetry/telemetryRecents';

const checkoutStarted = TelemetrySchemaValidator.defineEvent({
  name: 'checkout.started',
  description: 'Visitor entered checkout.',
  stage: 'client',
  fields: {
    orderId: { type: 'id', required: true },
    currency: { type: 'enum', values: ['USD', 'EUR', 'RUB'] as const, required: true },
    total: { type: 'number', unit: 'USD', required: true },
    couponApplied: { type: 'boolean' },
    scheduledAt: { type: 'date' },
    note: { type: 'string', maxLength: 32 },
  },
});

const itemAdded = TelemetrySchemaValidator.defineEvent({
  name: 'cart.item.added',
  fields: {
    sku: { type: 'id', required: true },
    qty: { type: 'number' },
  },
});

it('completes project events and attributes from the host schema', () => {
  const catalog = TelemetrySchemaCatalog.build('test', [
    { reference: { namespace: 'shop', name: 'checkout', version: '1.0.0' }, telemetryEvents: [checkoutStarted.schema] },
    { reference: { namespace: 'shop', name: 'shop', version: '1.0.0' }, paletteTelemetryEvents: [itemAdded.schema] },
  ]);
  // Autocomplete lists ALL events (palette events first, not cut off at 8) even with spaces around '='
  const autocomplete = new QueryAutocompleteEngine();
  const allEvSuggestions = autocomplete.suggest('event=', catalog);
  expect(allEvSuggestions.length).toBe(HOST_TELEMETRY_EVENTS.length + 2);
  expect(allEvSuggestions[0]?.label).toBe('checkout.started');
  expect(allEvSuggestions[1]?.label).toBe('cart.item.added');

  const spacedEvSuggestions = autocomplete.suggest('event = ', catalog);
  expect(spacedEvSuggestions.length).toBe(HOST_TELEMETRY_EVENTS.length + 2);
  expect(spacedEvSuggestions[0]?.insert).toBe('event=checkout.started ');

  const evSuggestions = autocomplete.suggest('event=check', catalog);
  expect(evSuggestions.some((s) => s.label === 'checkout.started')).toBe(true);

  const enumSuggestions = autocomplete.suggest('event=checkout.started currency=', catalog);
  expect(enumSuggestions.map((s) => s.label)).toEqual(['currency=USD', 'currency=EUR', 'currency=RUB']);

  const fieldSuggestions = autocomplete.suggest('event=checkout.started tot', catalog);
  expect(fieldSuggestions[0]?.label).toBe('total>');

  const pipeSuggestions = autocomplete.suggest('event=checkout.started | p95(t', catalog);
  expect(pipeSuggestions.some((s) => s.label === 'p95(total) by route')).toBe(true);

  // Experiments: the host exposure event, its branch and the visit tags are all completable.
  expect(autocomplete.suggest('event=exposure attrs.bra', catalog).map((s) => s.label)).toContain('attrs.branch=');
  expect(autocomplete.suggest('last=7d attrs.exp', catalog).map((s) => s.label)).toEqual([
    'attrs.experiment=', 'attrs.experiments=', 'attrs.experimentsPreview=',
  ]);
  expect(autocomplete.suggest('last=7d event=exposure | ', catalog).map((s) => s.label)).toContain('count, visitors by attrs.branch');
  expect(HOST_TELEMETRY_EVENTS.find((event) => event.name === 'exposure')?.fields).toHaveProperty('experimentsPreview');

  // Mid-token detection drives Enter-to-accept vs Enter-to-run
  expect(QueryAutocompleteEngine.isMidToken('ev')).toBe(true);
  expect(QueryAutocompleteEngine.isMidToken('event=')).toBe(true);
  expect(QueryAutocompleteEngine.isMidToken('event = ')).toBe(true);
  expect(QueryAutocompleteEngine.isMidToken('event=check')).toBe(true);
  expect(QueryAutocompleteEngine.isMidToken('event=checkout.started ')).toBe(false);
  expect(QueryAutocompleteEngine.isMidToken('')).toBe(false);
});

describe('telemetryRecents localStorage history', () => {
  it('deduplicates queries, updates usedAt on re-run, bounds list to 30, and supports remove/clear', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    const recents = new RecentQueriesStore(storage);
    recents.record('level=error', Date.UTC(2026, 10, 28, 20, 0, 0));
    recents.record('event=telemetry.query.run', Date.UTC(2026, 10, 28, 20, 5, 0));
    // Re-running with extra whitespace deduplicates and moves to top with fresh timestamp
    const afterDedup = recents.record('  level=error  ', Date.UTC(2026, 10, 28, 20, 10, 0));
    expect(afterDedup).toEqual([
      { query: 'level=error', usedAt: '2026-11-28T20:10:00.000Z' },
      { query: 'event=telemetry.query.run', usedAt: '2026-11-28T20:05:00.000Z' },
    ]);

    expect(recents.remove('level=error')).toHaveLength(1);
    expect(recents.clear()).toEqual([]);
    expect(recents.load()).toEqual([]);

    // Cap at 30 entries
    for (let i = 0; i < 40; i++) {
      recents.record(`event=ev.${i}`, Date.UTC(2026, 10, 28, 20, 0, i));
    }
    const capped = recents.load();
    expect(capped).toHaveLength(30);
    expect(capped[0].query).toBe('event=ev.39');
  });
});
