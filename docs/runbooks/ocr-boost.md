# Runbook: временный разгон OCR при массовых прогонах (`OCR_WORKERS`, #1499)

## Цель

Временно ускорить в 2–3× разбор большой очереди фонового OCR (`file-ocr` — миграция архивов, массовый бэкфилл) за счёт запуска 2–3 параллельных Uvicorn-воркеров внутри `nodus_ocr` и затем безопасно вернуть сервер к штатному режиму `1` воркера без потери задач в Redis.

## Предусловия

- Боевой Linux-сервер `nodus-server` (`/srv/nodus`, Docker Compose, образ `nodus-ocr` с поддержкой `OCR_WORKERS`, #1499).
- Свободные ресурсы на хосте: проверьте `uptime` и `free -h` — для `2` воркеров нужно ≥ 8 свободных потоков CPU и ≥ 10 ГБ свободной ОЗУ (с учётом `/tmp` в `tmpfs` и отключённого swap контейнера, #1773), для `3` воркеров — ≥ 12 свободных P-потоков и ≥ 12 ГБ свободной ОЗУ.
- Контейнер `nodus_ocr` запускается с `oom_score_adj: 500`, `memswap_limit == memory` (запрет своп-трешинга на NVMe) и `/tmp` в `tmpfs` (`compose.prod.yaml`), чтобы при редком пике на тяжёлых сканах ядро защищало БД, API и SSD.

### Рекомендуемые профили

| Режим | `OCR_WORKERS` | `OCR_CONCURRENCY` | `OCR_OMP_THREADS` | `NODUS_OCR_CPU_LIMIT` | `NODUS_OCR_MEM_LIMIT` | Когда использовать |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| **Штатный (дефолт)** | `1` | `1` | `4` | `4.0` | `4g` | Повседневная работа офиса |
| **Разгон ×2 (рекомендуемый)** | `2` | `2` | `4` | `8.0` | `10g` | Оптимальный режим массовой миграции и бэкфилла (~2.5× ускорение без OOM и свопинга на чертежах A1) |
| **Разгон ×3 (только 12+ P-потоков)** | `3` | `3` | `4` | `12.0` | `12g` | Серверы с ≥ 12 свободными P-потоками и ≥ 12 ГБ свободной RAM |

> **Почему `OCR_OMP_THREADS=4`, `OCR_ALLOW_SPINNING=false`, `cpu_shares: 256` и ПОЧЕМУ НЕЛЬЗЯ `OCR_CPUSET=12-19` (#1899):** этап распознавания `Rec` в RapidOCR/ONNX не масштабируется выше ~4 потоков на один процесс, а `OCR_ALLOW_SPINNING=false` отключает busy-spin пула ONNX Runtime. На гибридных CPU вроде `i5-13600K` (P-ядра `0–11`, E-ядра `12–19`) **не прибивайте `nodus_ocr` к E-ядрам `12-19`** — на Gracemont E-ядрах `ch_PP-OCRv5_det_server.onnx` замедляется в **~35×** (`~100 с` вместо `2,8 с`), что приводит к массовым `504 Gateway Timeout`. Вместо этого оставьте `OCR_CPUSET` пустым (приоритет регулирует `NODUS_OCR_CPU_SHARES=256` — днём приоритет у `api`/`postgres`/поиска, в простое OCR забирает быстрые P-ядра) либо явно выделите 2 P-ядра (`OCR_CPUSET=8-11`), оставив `0–7` и `12–19` основному контуру.

## Шаги (включение разгона)

1. Подключитесь к серверу и проверьте свободные ресурсы:

```bash
ssh nodus-server
cd /srv/nodus
free -h && nproc && uptime
```

2. В `/srv/nodus/.env` задайте (или обновите) 4 переменные под выбранный профиль (рекомендуемый пример для **×2**):

```env
OCR_WORKERS=2
OCR_CONCURRENCY=2
NODUS_OCR_CPU_LIMIT=8.0
NODUS_OCR_MEM_LIMIT=10g
```

3. Пересоздайте **только** `ocr` и `api` (очередь BullMQ в `nodus_redis` не затрагивается; `-p nodus --project-directory /srv/nodus` и версионированный путь `kit/v${VER}/` обязательны по ADR-0036):

```bash
VER=$(grep '^NODUS_VERSION=' /srv/nodus/.env | cut -d= -f2)
docker compose -p nodus --project-directory /srv/nodus --env-file /srv/nodus/.env \
  -f "/srv/nodus/kit/v${VER}/docker-compose.yml" -f "/srv/nodus/kit/v${VER}/compose.prod.yaml" \
  up -d --no-deps ocr api
```

## Проверка результата

1. Дождитесь статуса `healthy` у обоих контейнеров (`nodus_ocr` и `nodus_api`):

```bash
docker ps --filter "name=nodus_(ocr|api)" --format "table {{.Names}}\t{{.Status}}"
```

2. Убедитесь, что `/health` внутри `nodus_ocr` сообщает нужное число воркеров, а в логах стартовали `N` процессов с разными `pid`:

```bash
docker exec nodus_ocr python3 -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:9008/health').read().decode())"
docker logs --tail 30 nodus_ocr 2>&1 | grep "Запуск nodus_ocr"
```

3. Проверьте параллельную загрузку CPU/RAM и отсутствие OOM:

```bash
docker stats --no-stream nodus_ocr nodus_api
```

При `OCR_WORKERS=2` и активной очереди `nodus_ocr` должен стабильно выходить на ~`600–780%` CPU при потреблении памяти `< 10g` (для `OCR_WORKERS=3` — до ~`1150%` CPU и `< 12g`) и `0` байт в swap.

## Откат (возврат к штатному режиму после разбора очереди)

1. Верните дефолтные значения в `/srv/nodus/.env` (или закомментируйте строки — сработают дефолты compose):

```env
OCR_WORKERS=1
OCR_CONCURRENCY=1
NODUS_OCR_CPU_LIMIT=4.0
NODUS_OCR_MEM_LIMIT=4g
```

2. Пересоздайте только `ocr` и `api`:

```bash
VER=$(grep '^NODUS_VERSION=' /srv/nodus/.env | cut -d= -f2)
docker compose -p nodus --project-directory /srv/nodus --env-file /srv/nodus/.env \
  -f "/srv/nodus/kit/v${VER}/docker-compose.yml" -f "/srv/nodus/kit/v${VER}/compose.prod.yaml" \
  up -d --no-deps ocr api
```

3. Проверьте, что `/health` вернул `"workers": 1`, а `docker stats --no-stream nodus_ocr` показывает лимит `4GiB`.
