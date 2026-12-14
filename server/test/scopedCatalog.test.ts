import { describe, expect, it } from 'vitest';
import { TelemetrySchemaCatalog } from '../src/schemaCatalog';

describe('scoped descriptors in the event catalog', () => {
  it('preserves scoped brand and nested tileName in TelemetrySchemaCatalog.build', () => {
    const cat = TelemetrySchemaCatalog.build('proj_1', [
      {
        reference: { namespace: '@acme/shop', name: 'forms/button', version: '1.2.3' },
        paletteTelemetryEvents: [{ name: 'shop.ready', stage: 'client', description: 'Ready', fields: {} }],
        telemetryEvents: [{ name: 'btn.clicked', stage: 'client', description: 'Clicked', fields: {} }],
      },
    ]);
    expect(cat.schemaHash).toBeTruthy();
    expect(cat.groups.some((g) => g.brand === 'mosetta-host')).toBe(true);
    expect(cat.groups.some((g) => g.brand === '@acme/shop' && g.tileName === 'forms/button' && g.version === '1.2.3')).toBe(true);
  });

  it('deduplicates repeated palette and tile telemetry groups in TelemetrySchemaCatalog.build', () => {
    const desc = {
      reference: { namespace: '@acme/shop', name: 'forms/button', version: '1.2.3' },
      paletteTelemetryEvents: [{ name: 'shop.ready', stage: 'client', description: 'Ready', fields: {} }],
      telemetryEvents: [{ name: 'btn.clicked', stage: 'client', description: 'Clicked', fields: {} }],
    } as const;
    const cat = TelemetrySchemaCatalog.build('proj_1', [desc, desc]);
    const paletteGroups = cat.groups.filter((g) => g.brand === '@acme/shop' && !g.tileName);
    const tileGroups = cat.groups.filter((g) => g.brand === '@acme/shop' && g.tileName === 'forms/button');
    expect(paletteGroups).toHaveLength(1);
    expect(tileGroups).toHaveLength(1);
  });
});
