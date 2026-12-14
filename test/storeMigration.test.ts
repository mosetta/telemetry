import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { exportStore, importStore } from '../tools/moveStore.mjs';
import { TELEMETRY_MIGRATIONS } from '../src/store/migrations';

describe('palette store migration', () => {
  it('moves only the selected project, preserves revisions, retries safely and rolls back conflicts', () => {
    const registry = new DatabaseSync(':memory:');
    const palette = new DatabaseSync(':memory:');
    for (const step of TELEMETRY_MIGRATIONS) registry.exec(step.sql);
    registry.exec(`CREATE TABLE projects(id TEXT);
      INSERT INTO project_telemetry_dashboards VALUES ('shop', 'a', 'stats', 'Stats', '', '[]', 17), ('other', 'b', 'stats', 'Foreign', '', '[]', 22);
      INSERT INTO project_telemetry_alerts VALUES ('shop', 'tile-errors', 'Errors', 0, 'critical', '| count', 'count',
        '>=', 1, '1h', 'tile', '', 123, 42);`);
    const snapshot = JSON.parse(JSON.stringify(exportStore(registry, 'shop')));
    expect(snapshot.project_telemetry_dashboards).toHaveLength(1);
    expect(() => importStore(registry, 'shop', snapshot)).toThrow('isolated');
    expect(() => importStore(palette, 'other', snapshot)).toThrow('Invalid project');
    expect(importStore(palette, 'shop', snapshot)).toBe(2);
    expect(importStore(palette, 'shop', snapshot)).toBe(0);
    expect(exportStore(palette, 'shop')).toEqual(snapshot);
    expect(exportStore(registry, 'shop')).toEqual(snapshot);
    snapshot.project_telemetry_alerts.push({ ...snapshot.project_telemetry_alerts[0], id: 'new' });
    snapshot.project_telemetry_dashboards[0].title = 'Regression';
    expect(() => importStore(palette, 'shop', snapshot)).toThrow('Conflict');
    expect(exportStore(palette, 'shop')).toEqual(exportStore(registry, 'shop'));
    registry.close();
    palette.close();
  });
});
