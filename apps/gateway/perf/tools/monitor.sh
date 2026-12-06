#!/usr/bin/env bash
# Монитор стека для k6-прогонов #117 / #473: каждые 10 с — CPU/RAM ядра и
# AI-контейнеров, GPU (VRAM + загрузка), активные PG-сессии, события за минуту,
# длина Redis-стрима, pending-хвост gateway, очереди BullMQ search-embed и число
# векторных чанков search_chunks.
# Запуск: ENV_FILE=/srv/nodus/.env bash tools/monitor.sh run/monitor-<профиль>.log
set -uo pipefail
OUT=${1:-run/monitor.log}
ENV_FILE=${ENV_FILE:-/srv/nodus/.env}
REDIS_PW=""
if [ -f "$ENV_FILE" ]; then
  REDIS_PW=$(grep -E '^REDIS_PASSWORD=' "$ENV_FILE" | head -n 1 | cut -d= -f2- | tr -d '\r\n"'"'")
fi

# Передаём пароль через окружение родительского процесса без раскрытия в argv (`ps aux`).
redis_cmd() {
  if [ -n "$REDIS_PW" ]; then
    REDISCLI_AUTH="$REDIS_PW" docker exec -e REDISCLI_AUTH nodus_redis redis-cli "$@" 2>/dev/null
  else
    docker exec nodus_redis redis-cli "$@" 2>/dev/null
  fi
}

mkdir -p "$(dirname "$OUT")"
echo "ts [core+ai cpu/mem] gpu pg_active events_1m chunks stream_len pending embed_w/p/d/a/f" >> "$OUT"
while true; do
  ts=$(date +%H:%M:%S)
  # Собираем только реально запущенные контейнеры — опциональные AI-профили могут быть выключены.
  running_targets=$(docker ps --format '{{.Names}}' 2>/dev/null \
    | grep -E '^nodus_(api|gateway|postgres|redis|embed|rerank|ocr|stt)$' | sort || true)
  if [ -n "$running_targets" ]; then
    # shellcheck disable=SC2086
    stats=$(docker stats --no-stream --format '{{.Name}}={{.CPUPerc}}/{{.MemUsage}}' $running_targets 2>/dev/null \
      | sort | sed 's/ \/ /\//g' | tr '\n' ' ' || true)
  else
    stats=""
  fi
  gpu=$(nvidia-smi --query-gpu=memory.used,utilization.gpu --format=csv,noheader,nounits 2>/dev/null \
    | head -n 1 | tr -d ' ' | sed 's/,/MiB_gpu=/; s/$/%/' || true)
  [ -n "$gpu" ] || gpu="n/a"
  pg_active=$(docker exec nodus_postgres psql -U nodus -d nodus -tAc \
    "SELECT count(*) FROM pg_stat_activity WHERE state='active'" 2>/dev/null || echo "?")
  events_1m=$(docker exec nodus_postgres psql -U nodus -d nodus -tAc \
    "SELECT count(*) FROM events WHERE created_at > now() - interval '1 minute'" 2>/dev/null || echo "?")
  chunks=$(docker exec nodus_postgres psql -U nodus -d nodus -tAc \
    "SELECT count(*) FROM search_chunks" 2>/dev/null || echo "?")
  stream_len=$(redis_cmd XLEN nodus:domain:events || echo "?")
  stream_pending=$(redis_cmd --raw XPENDING nodus:domain:events nodus:gateway | head -n 1 || true)
  [ -n "$stream_pending" ] || stream_pending="?"
  emb_w=$(redis_cmd LLEN nodus:search-embed:wait || echo "0")
  emb_p=$(redis_cmd ZCARD nodus:search-embed:prioritized || echo "0")
  emb_d=$(redis_cmd ZCARD nodus:search-embed:delayed || echo "0")
  emb_a=$(redis_cmd LLEN nodus:search-embed:active || echo "0")
  emb_f=$(redis_cmd ZCARD nodus:search-embed:failed || echo "0")
  echo "$ts [$stats] gpu=$gpu pg_active=$pg_active events_1m=$events_1m chunks=$chunks stream=$stream_len pend=$stream_pending embed=${emb_w}/${emb_p}/${emb_d}/${emb_a}/${emb_f}" >> "$OUT"
  sleep 10
done
