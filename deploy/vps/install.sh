#!/bin/sh
# Install only the collector's Compose files. Preserve host configuration and secrets.
set -eu

target=${MOSETTA_DIR:-/opt/mosetta}
base=${TELEMETRY_RAW_BASE:-https://raw.githubusercontent.com/mosetta/telemetry/main/deploy/vps}
case "${1:-primary}" in
  primary)
    set -- docker-compose.telemetry.yml docker-compose.telemetry.cluster.yml docker-compose.clickhouse-s3.yml \
      telemetry/clickhouse-low-mem.xml clickhouse/entrypoint.sh clickhouse/maintenance.sh clickhouse/client.xml \
      clickhouse-backup.sh clickhouse-restore.sh systemd/mosetta-clickhouse-backup.service systemd/mosetta-clickhouse-backup.timer
    ;;
  worker) set -- docker-compose.telemetry.worker.yml ;;
  *) printf '%s\n' 'Usage: install.sh [primary|worker]' >&2; exit 1 ;;
esac
test -d "$target" || { printf 'Missing host directory %s\n' "$target" >&2; exit 1; }
scratch=$(mktemp -d)
trap 'rm -r "$scratch"' EXIT
for file do
  mkdir -p "$scratch/$(dirname "$file")"
  curl -fsSL "$base/$file" -o "$scratch/$file"
done
for file do
  case "$file" in *.sh) mode=755 ;; *) mode=644 ;; esac
  mkdir -p "$target/$(dirname "$file")"
  install -m "$mode" "$scratch/$file" "$target/$file"
done
printf 'Installed telemetry overlays in %s. Configure the environment and Compose file list before starting services.\n' "$target"
