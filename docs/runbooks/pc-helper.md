# Runbook: временное подключение мощного ПК-помощника для OCR и векторов

## Цель

Подключить личный мощный ПК владельца (Windows + Docker Desktop + WSL2, GPU `RTX 4070 Ti Super 16 ГБ` + CPU `AMD Ryzen 9 7950X` 16 ядер / 32 потока с AVX-512) в качестве временного дополнительного воркера к общим очередям BullMQ прода (`file-ocr` и `search-embed`) — без дублирования задач, без остановки прода и с возможностью безопасно отключиться в любой момент.

## Когда это действительно нужно (пороги сервера)

Штатный сервер `nodus-server` (`Intel Core i5-13600K`, 32 ГБ RAM, `GTX 1660 Ti 6 ГБ`) покрывает повседневную активность ~170 сотрудников с большим запасом:

| Поток | Повседневная нагрузка офиса | Мощность сервера (в сутки) | Запас | Когда имеет смысл подключать ПК |
| --- | --- | --- | :---: | --- |
| **Векторизация** (`search-embed`, `GTX 1660 Ti`) | ~2 000–3 500 векторов/день (~2 250 сообщений + ~450 файлов) | ~220 000 векторов/сутки (~150–175/мин) | ~60× | Очередь `prioritized > 20 000` (массовый импорт, полный переиндекс) |
| **OCR сканов** (`file-ocr`, `i5-13600K`, `OCR_WORKERS=1`) | ~400–900 стр./день (пик ~2 000 стр.) | ~7 000–9 000 стр./сутки (при `OCR_WORKERS=2` — до ~18 000) | ~8–15× | Очередь `prioritized > 1 500` пачек (импорт архивов Е-дело / ПСД, > 7–10 тыс. сканированных страниц) |

> Для разового пика в 2–3 тыс. страниц достаточно штатного разгона сервера до `OCR_WORKERS=2` по [ocr-boost.md](./ocr-boost.md). ПК-помощник нужен при залповой нагрузке на десятки тысяч документов или векторном переиндексе всей базы.

## Архитектура и предусловия

- **Ноль дублей:** BullMQ в `nodus_redis` атомарно выдаёт каждую задачу ровно одному воркеру (либо серверу `nodus_api`, либо ПК). При остановке ПК незавершённые 1–5 задач автоматически возвращаются в очередь через 1–2 минуты.
- **Изоляция API:** контейнер `pc_nodus_worker` запускается из официального образа `ghcr.io/passat-project/nodus-api:<ВЕРСИЯ_ПРОДА>` с обязательными флагами `NODUS_WORKERS_DISABLED=1` и `MAIL_RECEPTION_DISABLED=1` — HTTP-сервер, WebSocket, кроны, outbox и приём почты на ПК **выключены**, работают только воркеры `file-ocr` и/или `search-embed`.
- **Никаких секретов в git:** рабочие файлы, `.env` и скачанная модель хранятся только локально на ПК в `D:\NodusMigration\pc-helper\`:
  - `pc-worker.env` — копия подключений к БД/Redis/MinIO прода через `host.docker.internal` (порты SSH-туннеля);
  - `pc-worker.mjs` — минимальный запуск `NestFactory.createApplicationContext` + воркеры `file-ocr` / `search-embed` + телеметрия `/__stats`;
  - `s3-cache-proxy.mjs` — опциональный локальный S3-кэш-прокси (`127.0.0.1:19001`), отдающий совпадающие по SHA-256 файлы с диска `D:\` без гонки трафика по VPN (если кэша нет — прозрачно проксирует в MinIO прода на `127.0.0.1:19000`);
  - `ocr-lb.mjs` — лёгкий балансировщик `least-connections` для пула CPU-контейнеров;
  - `models/Qwen3-Embedding-4B-Q4_K_M.gguf` — та же модель эмбеддингов, что на проде (косинусное совпадение ≥ `0.9998`);
  - `start.ps1`, `stop.ps1`, `status.ps1` — скрипты управления.
- **Версии образов:**
  - `pc_nodus_worker` должен совпадать по версии (`0.X.Y`) с продом (или быть совместим по схеме таблиц `file_text_extracts`, `file_text_pages`, `search_documents`, `search_chunks`, `search_chat_backfill_state`).
  - GPU-образ OCR (`nodus-ocr-cuda:gpu13-safe`) должен быть собран с `--build-arg OCR_RUNTIME=cuda` из ветки не ниже `#1654` + `#1663` (защита от тихого CUDA OOM и `kSameAsRequested` + `HEURISTIC`).

## Шаги (подключение и запуск)

### 1. Проверить очереди на проде

```bash
ssh nodus-server 'docker exec nodus_redis sh -c "for q in nodus:file-ocr nodus:search-embed; do p=\$(REDISCLI_AUTH=\"\$REDIS_PASSWORD\" redis-cli --no-auth-warning ZCARD \"\$q:prioritized\"); a=\$(REDISCLI_AUTH=\"\$REDIS_PASSWORD\" redis-cli --no-auth-warning LLEN \"\$q:active\"); echo \"\$q prioritized=\$p active=\$a\"; done"'
```

### 2. Узнать текущие внутренние IP контейнеров прода и поднять SSH-туннель

После перезагрузки сервера или пересоздания контейнеров БД/Redis/MinIO их внутренние IP в Docker-сети могут смениться — всегда проверяйте их перед туннелем:

```bash
ssh nodus-server "docker inspect -f '{{.Name}} {{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' nodus_postgres nodus_redis nodus_minio"
```

Поднимите SSH-туннель в отдельном окне PowerShell (подставив фактические IP вместо примеров `172.18.0.5/4/8`):

```powershell
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 `
  -L 127.0.0.1:15432:172.18.0.5:5432 `
  -L 127.0.0.1:16379:172.18.0.4:6379 `
  -L 127.0.0.1:19000:172.18.0.8:9000 `
  nodus-server
```

*(Опционально, если на диске `D:\` есть локальный кэш файлов миграции)* поднимите в другом окне локальный S3-кэш-прокси:

```powershell
$env:PROXY_HOST='127.0.0.1'; $env:PROXY_PORT='19001'; $env:UPSTREAM_HOST='127.0.0.1'; $env:UPSTREAM_PORT='19000'
node D:\NodusMigration\pc-helper\s3-cache-proxy.mjs
```

> Если локальный кэш не используется, в `pc-worker.env` укажите `S3_ENDPOINT=http://host.docker.internal:19000` (напрямую на SSH-туннель к MinIO).

### 3. Запустить помощник (выберите нужный профиль)

- **Быстрый перезапуск уже созданных контейнеров:**

```powershell
pwsh -NoProfile -File D:\NodusMigration\pc-helper\start.ps1
```

- **Профиль A — только векторы (`RTX 4070 Ti Super`, ~1 000 векторов/мин):**
  - `pc_nodus_embed`: `ghcr.io/ggml-org/llama.cpp:server-cuda` с `--parallel 4 --ctx-size 8192 --ubatch-size 2048 --n-gpu-layers 99`.
  - `pc_nodus_worker`: `PC_ENABLE_EMBED=1`, `PC_EMBED_CONCURRENCY=4`, `PC_ENABLE_OCR=0`.
- **Профиль B — только OCR на CPU AVX-512 (`Ryzen 9 7950X`, ~8–10 пачек/мин, безопасно днём):**
  - `4` контейнера `pc_nodus_ocr_cpu_1..4` (`OCR_DEVICE=cpu`, `OCR_WORKERS=1`, `OCR_OMP_THREADS=4`, `OMP_WAIT_POLICY=PASSIVE` — всего 16 из 32 потоков) за балансировщиком `pc_nodus_ocr_lb` (`ocr-lb.mjs`) + `pc_nodus_worker_ocr_cpu` (`PC_ENABLE_OCR=1`, `PC_OCR_CONCURRENCY=4`, `PC_ENABLE_EMBED=0`).
- **Профиль C — максимальный гибрид на ночь (GPU OCR + 4× CPU AVX-512 OCR):**
  - Используется, когда очередь `search-embed` уже близка к `0` (или `pc_nodus_embed` выключен — все 16 ГБ VRAM свободны).
  - `pc_nodus_ocr` из свежего образа (`OCR_RUNTIME=cuda`, с фиксами `#1654` и `#1663`): `OCR_DEVICE=cuda`, `OCR_WORKERS=1`, `OCR_CUDA_MEM_LIMIT_MB=0` (стратегия `kSameAsRequested` + `HEURISTIC` + сторож `libcudart` включены в коде).
  - Плюс `pc_nodus_worker` (`PC_ENABLE_OCR=1`, `PC_OCR_CONCURRENCY=1`, `PC_ENABLE_EMBED=0`) **параллельно** с пулом `4× CPU AVX-512` (`pc_nodus_worker_ocr_cpu`).
  - Не запускайте `OCR_WORKERS=2` на одной 16 ГБ карте под Windows WDDM: VRAM уходит в своп системной ОЗУ и скорость падает.

## Проверка результата и обязательный контроль качества

1. Сводка скорости, кэша, CPU/RAM и GPU:

```powershell
pwsh -NoProfile -File D:\NodusMigration\pc-helper\status.ps1
```

2. **Обязательно через 3–5 минут после старта GPU OCR** проверьте в БД прода, что записываются непустые страницы (защита от тихих сбоев):

```bash
ssh nodus-server 'docker exec nodus_postgres psql -U nodus -d nodus -t -A -c "SELECT date_trunc('\''minute'\'', updated_at), count(*) AS pages, count(*) FILTER (WHERE length(text) = 0) AS empty_pages, round(avg(length(text))) AS avg_len FROM file_text_pages WHERE updated_at >= now() - interval '\''10 minutes'\'' GROUP BY 1 ORDER BY 1 DESC LIMIT 10;"'
```

В норме `avg_len` на PDF-документах составляет сотни–тысячи символов, а `GET http://127.0.0.1:19008/health` возвращает `{"status":"ok","ready":true}`. Если `/health` перешёл в `503 unhealthy` (сработал сторож CUDA OOM `#1663`) — просто перезапустите `docker restart pc_nodus_ocr`.

## Совмещение с обновлением прода (`nodus-release`)

1. За 1 минуту до выкатки релиза поставьте ПК-помощник на паузу, чтобы не держать блокировки таблиц во время `prisma migrate deploy`:

```powershell
pwsh -NoProfile -File D:\NodusMigration\pc-helper\stop.ps1
```

2. Обычный релиз пересоздаёт только `nodus_api`, `nodus_web`, `nodus_gateway` — `postgres`, `redis` и `minio` не перезапускаются, поэтому SSH-туннель и `s3-cache-proxy.mjs` останавливать не нужно.
3. После того как прод стал `healthy`:
   - если схема таблиц поиска/OCR не менялась — достаточно запустить `pwsh -NoProfile -File D:\NodusMigration\pc-helper\start.ps1`;
   - если менялись миграции или логика воркеров поиска/OCR — пересоздайте `pc_nodus_worker` (и `pc_nodus_worker_ocr_cpu`) на новом релизном теге `ghcr.io/passat-project/nodus-api:<НОВАЯ_ВЕРСИЯ>`.

## Откат (отключение после разбора очереди)

1. Остановите все контейнеры помощника:

```powershell
pwsh -NoProfile -File D:\NodusMigration\pc-helper\stop.ps1
```

2. Закройте окна с SSH-туннелем и `s3-cache-proxy.mjs`.
3. Если на самом сервере временно включался разгон `OCR_WORKERS=2`, верните его в штатный режим `OCR_WORKERS=1` по [ocr-boost.md](./ocr-boost.md).
