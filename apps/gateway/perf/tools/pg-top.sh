#!/usr/bin/env bash
# Рентген PostgreSQL через pg_stat_statements (#1432):
#   ./pg-top.sh reset   — сбросить накопленную статистику перед нагрузочным прогоном
#   ./pg-top.sh report  — вывести cache hit ratio и ТОП-15 SQL по total_exec_time,
#                         mean_exec_time и shared_blks_read (чтения с диска)
set -euo pipefail

PG_CONTAINER="${PG_CONTAINER:-nodus_postgres}"
PG_USER="${PG_USER:-nodus}"
PG_DB="${PG_DB:-nodus}"
ACTION="${1:-report}"

run_sql() {
  docker exec -i "$PG_CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -v ON_ERROR_STOP=1 -c "$1"
}

if [[ "$ACTION" == "reset" ]]; then
  run_sql "SELECT pg_stat_statements_reset();"
  echo "[pg-top] Статистика pg_stat_statements сброшена."
  exit 0
fi

echo "=== Cache Hit Ratio и статистика БД ($PG_DB) ==="
run_sql "
SELECT
  datname,
  numbackends,
  xact_commit,
  xact_rollback,
  deadlocks,
  pg_size_pretty(temp_bytes) AS temp_written,
  round(100.0 * blks_hit / NULLIF(blks_hit + blks_read, 0), 2) AS cache_hit_pct
FROM pg_stat_database
WHERE datname = current_database();
"

echo "=== ТОП-15 запросов по общему времени (total_exec_time) ==="
run_sql "
SELECT
  calls,
  round(total_exec_time::numeric, 1) AS total_ms,
  round(mean_exec_time::numeric, 2) AS mean_ms,
  round(max_exec_time::numeric, 1) AS max_ms,
  rows,
  shared_blks_read AS disk_blks,
  left(regexp_replace(query, E'[\\n\\r\\s]+', ' ', 'g'), 110) AS sql_preview
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
ORDER BY total_exec_time DESC
LIMIT 15;
"

echo "=== ТОП-15 запросов по среднему времени (mean_exec_time, calls >= 5) ==="
run_sql "
SELECT
  calls,
  round(mean_exec_time::numeric, 2) AS mean_ms,
  round(max_exec_time::numeric, 1) AS max_ms,
  round(total_exec_time::numeric, 1) AS total_ms,
  rows,
  left(regexp_replace(query, E'[\\n\\r\\s]+', ' ', 'g'), 110) AS sql_preview
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND calls >= 5
ORDER BY mean_exec_time DESC
LIMIT 15;
"

echo "=== ТОП-15 запросов по чтениям с диска (shared_blks_read) ==="
run_sql "
SELECT
  calls,
  shared_blks_read AS disk_blks,
  shared_blks_hit AS hit_blks,
  round(mean_exec_time::numeric, 2) AS mean_ms,
  left(regexp_replace(query, E'[\\n\\r\\s]+', ' ', 'g'), 110) AS sql_preview
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND shared_blks_read > 0
ORDER BY shared_blks_read DESC
LIMIT 15;
"
