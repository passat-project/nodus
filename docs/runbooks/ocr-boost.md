# Runbook: временный разгон OCR при массовых прогонах (`OCR_WORKERS`, #1499)

## Цель

Временно ускорить в 2–3× разбор большой очереди фонового OCR (`file-ocr` — миграция архивов, массовый бэкфилл) за счёт запуска 2–3 параллельных Uvicorn-воркеров внутри `nodus_ocr` и затем безопасно вернуть сервер к штатному режиму `1` воркера без потери задач в Redis.

## Предусловия

- Боевой Linux-сервер `nodus-server` (`/srv/nodus`, Docker Compose, образ `nodus-ocr` с поддержкой `OCR_WORKERS`, #1499).
- Свободные ресурсы на хосте: проверьте `uptime` и `free -h` — для `2` воркеров нужно ≥ 8 свободных потоков CPU и ≥ 6 ГБ свободной ОЗУ, для `3` воркеров — ≥ 12 потоков и ≥ 8 ГБ ОЗУ.
- Контейнер `nodus_ocr` запускается с `oom_score_adj: 500` (`compose.prod.yaml`), чтобы при редком пике на тяжёлых сканах ядро защищало БД и API.

### Рекомендуемые профили

| Режим | `OCR_WORKERS` | `OCR_CONCURRENCY` | `OCR_OMP_THREADS` | `NODUS_OCR_CPU_LIMIT` | `NODUS_OCR_MEM_LIMIT` | Когда использовать |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| **Штатный (дефолт)** | `1` | `1` | `4` | `4.0` | `4g` | Повседневная работа офиса |
| **Разгон ×2** | `2` | `2` | `4` | `8.0` | `6g` | Умеренный бэкфилл днём при активных пользователях |
| **Разгон ×3** | `3` | `3` | `4` | `12.0` | `8g` | Массовая миграция / ночной прогон на сервере с 20+ потоками и ≥ 30 ГБ RAM |

> **Почему `OCR_OMP_THREADS` остаётся `4`:** этап распознавания `Rec` в RapidOCR/ONNX не масштабируется выше ~4 потоков на один процесс. Ускорение дают именно независимые воркеры (`OCR_WORKERS`), каждый со своим `asyncio.Semaphore(1)` и 4 потоками.

## Шаги (включение разгона)

1. Подключитесь к серверу и проверьте свободные ресурсы:

```bash
ssh nodus-server
cd /srv/nodus
free -h && nproc && uptime
```

2. В `/srv/nodus/.env` задайте (или обновите) 4 переменные под выбранный профиль (пример для **×3**):

```env
OCR_WORKERS=3
OCR_CONCURRENCY=3
NODUS_OCR_CPU_LIMIT=12.0
NODUS_OCR_MEM_LIMIT=8g
```

3. Пересоздайте **только** `ocr` и `api` (очередь BullMQ в `nodus_redis` не затрагивается; `-p nodus --project-directory /srv/nodus` и версионированный путь `kit/v${VER}/` обязательны по ADR-0036):

```bash
VER=$(grep '^NODUS_VERSION=' /srv/nodus/.env | cut -d= -f2)
docker compose -p nodus --project-directory /srv/nodus --env-file /srv/nodus/.env \
  -f "kit/v${VER}/docker-compose.yml" -f "kit/v${VER}/compose.prod.yaml" \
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

При `OCR_WORKERS=3` и активной очереди `nodus_ocr` должен стабильно выходить на ~`800–1150%` CPU при умеренном потреблении памяти (`< 8g`).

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
  -f "kit/v${VER}/docker-compose.yml" -f "kit/v${VER}/compose.prod.yaml" \
  up -d --no-deps ocr api
```

3. Проверьте, что `/health` вернул `"workers": 1`, а `docker stats --no-stream nodus_ocr` показывает лимит `4GiB`.
