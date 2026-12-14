import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { TELEMETRY_MIGRATIONS } from '../src/store/migrations.ts';

const TABLES = [
  ['project_telemetry_alerts', [
    'project_id', 'id', 'name', 'enabled', 'severity', 'query', 'metric', 'operator', 'threshold',
    'window', 'target_kind', 'target_ref', 'muted_until_ms', 'revision',
  ]],
  ['project_telemetry_dashboards', ['project_id', 'id', 'slug', 'title', 'description', 'widgets_json', 'updated_at_ms']],
];

/** Export one project's rows in one consistent, read-only snapshot. */
export function exportStore(db, projectId) {
  db.exec('BEGIN');
  try {
    const snapshot = { format: 1, projectId };
    for (const [table, columns] of TABLES) {
      snapshot[table] = db.prepare(`SELECT ${columns.join(', ')} FROM ${table} WHERE project_id = ? ORDER BY id`).all(projectId);
    }
    return snapshot;
  } finally {
    db.exec('ROLLBACK');
  }
}

/** Refuse mismatched targets or conflicting rows. A retry of the same snapshot changes nothing. */
export function importStore(db, projectId, snapshot) {
  assert(snapshot.format === 1 && snapshot.projectId === projectId, 'Invalid project snapshot');
  assert(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'projects'").get(),
    'Expected the isolated palette database');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const step of TELEMETRY_MIGRATIONS) db.exec(step.sql);
    let imported = 0;
    for (const [table, columns] of TABLES) {
      const rows = snapshot[table];
      assert(Array.isArray(rows), 'Missing rows for ' + table);
      assert(!db.prepare(`SELECT 1 FROM ${table} WHERE project_id <> ? LIMIT 1`).get(projectId), 'Foreign destination project');
      const insert = db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
        ON CONFLICT (project_id, id) DO NOTHING`);
      const read = db.prepare(`SELECT ${columns.join(', ')} FROM ${table} WHERE project_id = ? AND id = ?`);
      const seen = new Set();
      for (const row of rows) {
        assert(row.project_id === projectId && row.id && !seen.has(row.id), 'Foreign or duplicate record');
        seen.add(row.id);
        const values = columns.map((column) => row[column]);
        imported += insert.run(...values).changes;
        const copy = read.get(projectId, row.id);
        assert(copy && columns.every((column) => copy[column] === row[column]), 'Conflict in ' + table);
      }
    }
    db.exec('COMMIT');
    return imported;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

if (import.meta.main) {
  const [mode, projectId, source, destination] = process.argv.slice(2);
  assert(['export', 'import'].includes(mode) && projectId && source && destination,
    'Usage: node tools/moveStore.mjs export PROJECT REGISTRY.sqlite SNAPSHOT.json | import PROJECT SNAPSHOT.json PALETTE.sqlite');
  const exporting = mode === 'export';
  const db = new DatabaseSync(exporting ? source : destination, { readOnly: exporting });
  try {
    if (exporting) {
      const snapshot = exportStore(db, projectId);
      writeFileSync(destination, JSON.stringify(snapshot), { mode: 0o600, flag: 'wx' });
      console.log('Exported %d records', TABLES.reduce((n, [table]) => n + snapshot[table].length, 0));
    } else {
      console.log('Imported %d records', importStore(db, projectId, JSON.parse(readFileSync(source, 'utf8'))));
    }
  } finally {
    db.close();
  }
}
