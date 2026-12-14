export const TELEMETRY_MIGRATIONS = [
  { name: '@mosetta/telemetry/alerts-v1', sql: `CREATE TABLE IF NOT EXISTS project_telemetry_alerts (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  severity TEXT NOT NULL CHECK (severity IN ('warn', 'critical')),
  query TEXT NOT NULL,
  metric TEXT NOT NULL,
  operator TEXT NOT NULL CHECK (operator IN ('>', '>=', '<', '<=', 'delta_pct_lt', 'delta_pct_gt')),
  threshold REAL NOT NULL,
  window TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('site', 'route', 'tile', 'palette')),
  target_ref TEXT NOT NULL,
  muted_until_ms INTEGER,
  revision INTEGER NOT NULL,
  PRIMARY KEY (project_id, id)
);
` },
  { name: '@mosetta/telemetry/dashboards-v1', sql: `CREATE TABLE IF NOT EXISTS project_telemetry_dashboards (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  widgets_json TEXT NOT NULL CHECK (json_valid(widgets_json) AND json_type(widgets_json) = 'array'),
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (project_id, id),
  UNIQUE (project_id, slug)
);
` },
] as const;
