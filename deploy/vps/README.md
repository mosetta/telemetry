# Self-hosted telemetry

The collector and database run as an optional Docker Compose overlay for the
[Mosetta VPS stack](https://github.com/mosetta/mosetta/tree/main/deploy/vps). Keep them on the private network.
Only the host receives browser beacons. The collector does not need storage credentials for the site's private code.

## Installation

Download the overlays into the directory that holds the host Compose file.
Use the same Compose project name as before to retain the existing `clickhouse_data` volume.
Set `TELEMETRY_RAW_BASE` to an immutable commit URL ending in `/deploy/vps` to pin the configuration files.

```sh
curl -fsSL https://raw.githubusercontent.com/mosetta/telemetry/main/deploy/vps/install.sh -o install-telemetry.sh
MOSETTA_DIR=/opt/mosetta sh install-telemetry.sh primary
cd /opt/mosetta
```

Set the following values in the existing private `.env`. Keep any other Compose files and profiles used by the host.
If upgrading a host with S3 storage, include the S3 overlay **before restarting services**, as described below.
Reuse existing credentials on upgrades. On a new deployment, generate separate random values of at least
32 bytes for all three secrets. The host and collector share the ingest secret and the source map token.
The source map token grants read-only access to private source maps across projects.
Omit it to disable symbolication.

```dotenv
COMPOSE_FILE=docker-compose.yml:docker-compose.telemetry.yml
COMPOSE_PROFILES=telemetry
TELEMETRY_IMAGE=ghcr.io/mosetta/telemetry-ingest:main
TELEMETRY_INGEST_URL=http://telemetry-ingest:9100
TELEMETRY_INGEST_SECRET=<collector-secret>
SOURCE_MAP_TOKEN=<source-map-token>
CLICKHOUSE_DATABASE=mosetta_telemetry
CLICKHOUSE_USER=mosetta
CLICKHOUSE_PASSWORD=<database-password>
```

For reproducible deployments, pin `TELEMETRY_IMAGE` to a digest. You can also build a local image
with `docker build -t telemetry-ingest:local server` from this repository and select that tag.
The collector defaults to `https://api.${PLATFORM_DOMAIN}/v1/internal/source-map` for source maps.
Set `SOURCE_MAP_ENDPOINT_URL` to override it.

```sh
docker compose config --quiet
docker compose up -d clickhouse telemetry-ingest edge-runtime
```

For a cluster, include `docker-compose.cluster.yml` and `docker-compose.telemetry.cluster.yml` on the primary.
Bind `CLUSTER_BIND_IP` only to a private interface reachable by the workers. On each worker, run the installer
with `worker` in place of `primary`, copy the configuration values to `.env.worker`, and set `PRIMARY_HOST`
to the primary's private address. Start the node with its existing project name.

```sh
docker compose -p mosetta-worker --env-file .env.worker -f docker-compose.worker.yml \
  -f docker-compose.telemetry.worker.yml --profile telemetry up -d
```

## Retention and storage

### ClickHouse Telemetry Retention (TTL)

Telemetry tables enforce automatic ClickHouse `TTL ... DELETE` policies on disk (configured in
`deploy/vps/.env` via `TELEMETRY_RETENTION_DAYS` and `TELEMETRY_ROLLUP_RETENTION_DAYS`):

| Table | Engine | Default TTL | Env override |
|---|---|---|---|
| `telemetry_events` | `MergeTree` (partitioned daily) | **14 days** (`ts`) | `TELEMETRY_RETENTION_DAYS` (min `1`) |
| `telemetry_symbolicated_stacks` | `ReplacingMergeTree(symbolicated_at)` | **14 days** (`symbolicated_at`) | `TELEMETRY_RETENTION_DAYS` (min `1`) |
| `telemetry_stage_rollups` | `AggregatingMergeTree` (partitioned monthly) | **90 days** (`bucket`) | `TELEMETRY_ROLLUP_RETENTION_DAYS` (min `7`) |

### ClickHouse on S3 and VPS migration

Use `docker-compose.clickhouse-s3.yml` alongside the source or release Compose file. In
`deploy/vps/.env` for a source checkout, or `/opt/mosetta/.env` for the default installer layout,
set `COMPOSE_FILE=docker-compose.yml:docker-compose.telemetry.yml:docker-compose.clickhouse-s3.yml`. If you already use extra
Compose files, append the S3 file to that list. Run the overlay installer above to download the scripts. Keep `.env` private.

On a dedicated telemetry ClickHouse, the S3 configuration sets the MergeTree storage policy
`mosetta_s3`. It applies to `telemetry_events`, `telemetry_stage_rollups`, and
`telemetry_symbolicated_stacks`. Table metadata still lives in the `clickhouse_data` volume.
The cache in that volume has a 2 GiB limit by default. Change it with `CLICKHOUSE_CACHE_MAX_SIZE`
using a ClickHouse size such as `4Gi`. Metadata, logs, and temporary files use additional disk space.
Keep using the S3 Compose file and data path for the lifetime of an S3-backed volume.

Set the following values for a fresh ClickHouse volume:

```dotenv
CLICKHOUSE_S3_ENDPOINT=https://s3.eu-central-1.amazonaws.com
CLICKHOUSE_S3_REGION=eu-central-1
CLICKHOUSE_S3_BUCKET=example-telemetry-data
CLICKHOUSE_S3_PREFIX=live/vps-a
CLICKHOUSE_S3_ACCESS_KEY_ID=<data-access-key>
CLICKHOUSE_S3_SECRET_ACCESS_KEY=<data-secret-key>
CLICKHOUSE_CACHE_MAX_SIZE=2Gi
TELEMETRY_ROLLUP_RETENTION_DAYS=180
```

| Provider | Endpoint | Region |
|---|---|---|
| AWS S3 | `https://s3.<region>.amazonaws.com` | Bucket region, e.g. `eu-central-1` |
| Cloudflare R2 | `https://<account-id>.r2.cloudflarestorage.com` | `auto` |
| Garage v2 | `http://garage:3900` on the same Compose network, or a reachable private S3 endpoint | Garage's `s3_region`, `auto` in the supplied config |

Create the buckets and keys before starting ClickHouse. Grant its data key list, read, write,
and delete access to the data location. For Garage, grant read and write on the data bucket with
`garage bucket allow --read --write <bucket> --key <key>`. Use a separate data prefix for each
ClickHouse volume. When all the data S3 variables are unset, ClickHouse uses its standard local disk.

#### Native S3 backups

Backups can be enabled for either storage mode. Set the following values in the same `.env`:

```dotenv
CLICKHOUSE_BACKUP_S3_URL=https://s3.eu-central-1.amazonaws.com/example-telemetry-backups/source-vps
CLICKHOUSE_BACKUP_S3_REGION=eu-central-1
CLICKHOUSE_BACKUP_S3_ACCESS_KEY_ID=<backup-access-key>
CLICKHOUSE_BACKUP_S3_SECRET_ACCESS_KEY=<backup-secret-key>
```

Use a private bucket or prefix separate from the live data, reachable after the source VPS goes
offline. For example, with local Garage for live data, put backups on remote Garage, AWS S3, or R2.
Give the source backup key list, read, write, and delete permissions on the backup location.
Use a read-only key on the destination until it needs to write backups of its own.

From the directory with the Compose files, run `./clickhouse-backup.sh`. It prints the backup ID
after ClickHouse confirms success. The first run is a full backup. Later runs use the last
successful backup as `base_backup`. Run `./clickhouse-backup.sh --full` regularly to start a new
chain. Keep every base required by the restore points you retain. Apply bucket expiry only once
you can retire whole chains. After the container has been recreated with the backup configuration,
enable the daily timer on a Linux VPS:

```sh
sudo install -m 644 systemd/mosetta-clickhouse-backup.service \
  systemd/mosetta-clickhouse-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now mosetta-clickhouse-backup.timer
sudo journalctl -u mosetta-clickhouse-backup.service
```

The service assumes scripts are in `/opt/mosetta`. For another placement, use
`systemctl edit mosetta-clickhouse-backup.service` to clear and replace `ExecStart` with the
absolute path to `clickhouse-backup.sh`. Check the first scheduled run and keep the latest
successful backup ID with the installation's recovery records.

#### Move ClickHouse to a clean VPS

1. Prepare the destination with a fresh ClickHouse volume and the same database name and
   ClickHouse version as the source. Set `CLICKHOUSE_IMAGE` to a matching Alpine image tag or
   digest. Keep every `telemetry-ingest` writer stopped on the
   destination. When using the installer, leave telemetry disabled during setup. Configure
   `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `TELEMETRY_INGEST_URL`, and `TELEMETRY_INGEST_SECRET`
   for cutover. Give the destination its own live S3 prefix (or leave live S3 unset for local
   storage) and access to the source backup URL. Keep the rollup retention setting on the
   destination at least as long as on the source.
2. Pause the source backup timer and let any running backup finish. Stop all source telemetry
   writers, including remote collectors, to allow their buffers to drain. Run
   `./clickhouse-backup.sh` on the source and save the resulting ID.
3. On the destination, run `./clickhouse-restore.sh <backup-id>`. It starts only ClickHouse
   and restores the database using the destination storage policy. The script requires an empty
   database. If a restore fails after creating tables, use a fresh destination volume and live
   S3 prefix for the next attempt.
4. Give the destination a writable backup location of its own. Apply that configuration with
   `docker compose up -d --no-deps --wait clickhouse`, then run `./clickhouse-backup.sh --full`
   and enable the destination timer. Start `telemetry-ingest` while keeping the producers
   paused. Check a known raw event and a historical rollup through MQL before forwarding
   telemetry traffic. Keep the original VPS and backup chain until verification is complete.

Use the same backup and restore procedure with a fresh volume to switch an existing local
installation to S3. Run the isolated Docker and Garage v2 test from a checkout with server dependencies installed (via `pnpm --dir server install --frozen-lockfile`)
using `./deploy/vps/clickhouse-s3.test.sh`. It checks local fallback, storage policy
and cache size, the incremental backup chain, and MQL results across a volume replacement.
