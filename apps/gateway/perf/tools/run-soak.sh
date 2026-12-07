#!/usr/bin/env bash
# Часовой профиль НФТ #117 / #473: 300 сокетов, ~500 сообщ/мин, бизнес-API и Поиск 2.0.
# При RESTART_AT > 0 в середине прогона выполняется docker restart nodus_gateway (массовый реконнект).
# Запуск (Linux прод):
#   DOCKER_NET=host API=http://127.0.0.1:3001 GW=ws://127.0.0.1:3002 ENV_FILE=/srv/nodus/.env bash tools/run-soak.sh
set -u
cd "$(dirname "$0")/.."
mkdir -p run

DURATION_S=${DURATION_S:-3660}
RESTART_AT=${RESTART_AT:-1800} # сек до рестарта gateway (0 = без рестарта)
DOCKER_NET=${DOCKER_NET:-}
ENV_FILE=${ENV_FILE:-/srv/nodus/.env}
LOG_TAG=${LOG_TAG:-soak}

ENV_FILE="$ENV_FILE" bash tools/monitor.sh "run/monitor-${LOG_TAG}.log" &
MON_PID=$!

RESTART_PID=""
if [ "$RESTART_AT" -gt 0 ]; then
  (sleep "$RESTART_AT" && echo "$(date +%H:%M:%S) restarting gateway" >> "run/${LOG_TAG}-restart.log" && docker restart nodus_gateway >> "run/${LOG_TAG}-restart.log" 2>&1) &
  RESTART_PID=$!
fi

NET_ARGS=()
if [ -n "$DOCKER_NET" ]; then
  NET_ARGS=(--network "$DOCKER_NET")
fi

MSYS_NO_PATHCONV=1 docker run --rm --name "nodus_k6_${LOG_TAG}" \
  "${NET_ARGS[@]}" \
  -v "$(pwd):/perf:ro" -w /perf \
  -e API="${API:-http://host.docker.internal:3001}" \
  -e GW="${GW:-ws://host.docker.internal:3002}" \
  -e VUS="${VUS:-300}" \
  -e SEND_EVERY_MS="${SEND_EVERY_MS:-20000}" \
  -e DURATION_MS=$((DURATION_S * 1000)) \
  -e PORTAL_MIX="${PORTAL_MIX:-1}" \
  -e SEMANTIC_MIX="${SEMANTIC_MIX:-1}" \
  -e REALISTIC_TEXT="${REALISTIC_TEXT:-1}" \
  -e PORTAL_API_RPM="${PORTAL_API_RPM:-180}" \
  -e SEARCH_INSTANT_RPM="${SEARCH_INSTANT_RPM:-30}" \
  -e SEARCH_SEMANTIC_RPM="${SEARCH_SEMANTIC_RPM:-10}" \
  -e SELF_CHURN_PROB="${SELF_CHURN_PROB:-0.003}" \
  grafana/k6:0.58.0 run hour-soak.js 2>&1 | tee "run/${LOG_TAG}.log"

kill "$MON_PID" ${RESTART_PID:+"$RESTART_PID"} 2>/dev/null || true
echo "${LOG_TAG} завершён — итоговые пороги выше; мониторинг: run/monitor-${LOG_TAG}.log"
