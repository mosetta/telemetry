import { DatabaseSync } from 'node:sqlite';
import { vi } from 'vitest';
import type { IMigration } from '@mosetta/server-action/server';

export function testDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  const query = vi.fn(async (sql: string, values: readonly (string | number | null)[]) => {
    const statement = sqlite.prepare(sql);
    const results = statement.all(...values);
    const columns = statement.columns().map((column) => column.name);
    const changes = sql.trimStart().startsWith('SELECT') ? 0 : sqlite.prepare('SELECT changes() n').get()!.n;
    return {
      columns, rows: results.map((item) => columns.map((key) => item[key])),
      changes, lastRowId: 0, rowsRead: results.length, rowsWritten: changes,
    };
  });
  return {
    query,
    batch: vi.fn(),
    async migrate(steps: readonly IMigration[]) {
      for (const step of steps) sqlite.exec(step.sql);
      return steps.map((step) => step.name);
    },
  };
}
