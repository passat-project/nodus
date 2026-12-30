# `infra/ocr` — Локальный сервис распознавания текста (OCR, #1246)

Минималистичный self-hosted микросервис распознавания сканов, фотографий и PDF на базе **RapidOCR v3 (`PP-OCRv5` ONNX)** + **RapidOrientation** + **pypdfium2** + **pillow-heif** (I11 zero cloud).

## Особенности

- **100% офлайн-старт и воспроизводимая сборка:** все Python-зависимости закреплены с SHA-256 хэшами в `requirements.lock` и устанавливаются через `pip install --require-hashes --no-deps` (W17-11), а все веса (`ch_PP-OCRv5_det_server`, `ch_PP-OCRv5_det_mobile`, `cyrillic_PP-OCRv5_rec_mobile`, `eslav_PP-OCRv5_rec_mobile`, `PP-LCNet_x1_0_doc_ori`) предзагружаются на этапе `docker build`. В проде контейнер работает в изолированной сети `nodus_internal` без доступа в интернет.
- **Точность и защита от OOM на документах, чертежах и скриншотах:** по умолчанию используется `det_server` (`limit_side_len=2048`, `Det.limit_type="max"`, `Global.max_side_len >= limit_side_len` — длинная сторона ограничена без апскейла узких скриншотов и префильтра 640px, #1941) + `cyrillic_PP-OCRv5_rec_mobile` (русский + белорусский `і`/`ў` + английские шифры) с выключенным китайским `line_cls` и умным автоповоротом страниц `0°/90°/180°/270°` (с защитой от ложных переворотов на крупноформатных чертежах A2/A1). На CPU принудительно отключены `enable_cpu_mem_arena` и `enable_mem_pattern` во всех ONNX-сессиях (включая `RapidOrientation`), в образе задан `MALLOC_ARENA_MAX=2`, а после каждого запроса OCR вызывается `gc.collect()` + `malloc_trim(0)` для возврата свободной кучи ОС без swap (#1773, #1941).
- **Форматы:** PDF (потоковый рендер только запрошенных страниц), JPG, PNG, WEBP, BMP, многостраничный TIFF, HEIC/HEIF.

## Эндпоинты

- `GET /health` — статус готовности моделей (`200 OK` или `503` при загрузке, сбое CUDA или зависшем инференсе `hung`), без авторизации (для Docker healthcheck в `nodus_internal`).
- `POST /v1/ocr/image` — `Authorization: Bearer <AUTH_TOKEN>`, `multipart/form-data` (`file`, опционально `prefilter=true` и `text_presence_only=true` для быстрого `det`-only отсева картинок без текста на 640px, #1250).
- `POST /v1/ocr/pdf-pages` — `Authorization: Bearer <AUTH_TOKEN>`, `multipart/form-data` (`file`, `pages="1,2"`, опционально `dpi`).
- `POST /v1/ocr/pdf-info` (алиас `/ocr/pdf-info`) — `Authorization: Bearer <AUTH_TOKEN>`, `multipart/form-data` (`file`): быстрый подсчёт страниц PDF через `pypdfium2` вне `ocr_semaphore`.
- `POST /v1/ocr/pdf-text` (алиас `/ocr/pdf-text`) — `Authorization: Bearer <AUTH_TOKEN>`, `multipart/form-data` (`file`, опционально `max_pages=200`): потоковое извлечение нативного текстового слоя крупных PDF (до 500 МБ) прямо с диска через `pypdfium2` без рендера (#1899).

## Переменные окружения

| Переменная                 | По умолчанию | Назначение                                                                                                                                                 |
| -------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_TOKEN`               | _(пусто)_    | Секретный Bearer-токен (совпадает с `OCR_AUTH_TOKEN` в API)                                                                                                |
| `OCR_DET_MODEL`            | `server`     | Детектор текста: `server` (точнее) или `mobile` (быстрее)                                                                                                  |
| `OCR_REC_LANG`             | `cyrillic`   | Распознаватель: `cyrillic` (лучше на рус/бел) или `eslav`                                                                                                  |
| `OCR_PDF_DPI`              | `220`        | DPI рендера PDF-страниц (`100..400`)                                                                                                                       |
| `OCR_LIMIT_SIDE_LEN`       | `2048`       | Максимальная сторона входного изображения для детектора                                                                                                    |
| `OCR_OMP_THREADS`          | `4`          | Лимит потоков CPU ONNX Runtime на один воркер (применяется ко всем сессиям, включая `RapidOrientation`, #1899)                                             |
| `OCR_ALLOW_SPINNING`       | `false`      | Запрещает busy-spin потоков ONNX Runtime (`session.intra_op/inter_op.allow_spinning=0`), убирая деградацию на 800% CPU под cgroup-квотой (#1899)           |
| `OCR_WORKERS`              | `1`          | Число независимых Uvicorn-воркеров (`1..4`, #1499; при `> 1` отправляет `Connection: close` для равномерной балансировки, #1663)                           |
| `OCR_DEVICE`               | `cpu`        | Режим выполнения: `cpu` (`0 ГБ VRAM`) или `cuda`                                                                                                           |
| `OCR_CUDA_MEM_LIMIT_MB`    | `0`          | Потолок VRAM для CUDA-арены ONNX Runtime в МБ (`0` — без жёсткого лимита, #1663)                                                                           |
| `OCR_CUDA_EXIT_ON_FAILURE` | `true`       | Завершать воркер (`exit 1`) после отправки `500` при сбое CUDA для автоперезапуска Docker/Uvicorn (#1667)                                                  |
| `OCR_REQUEST_TIMEOUT_SEC`  | `150.0`      | Серверный таймаут обработки одного OCR-запроса в секундах (`5..1800`, меньше клиентского `180 с`, W17-09, #1899)                                           |
| `OCR_CANCEL_GRACE_SEC`     | `15.0`       | Сколько секунд ждать остановки C++-потока после таймаута/отмены до срабатывания watchdog зависания (#1899)                                                 |
| `OCR_EXIT_ON_HANG`         | `true`       | При зависшем C++-потоке перевести `/health` в `503` и завершить воркер для чистого автоперезапуска (#1899)                                                 |
| `OCR_MAX_UPLOAD_BYTES`     | `524288000`  | Потолок размера загрузки (500 МБ по умолчанию, максимум 600 МБ); загрузки ≥ 150 МБ спулятся в `OCR_LARGE_TMP_DIR` (`/var/tmp`), не забивая `tmpfs` (#1899) |

## Временный разгон OCR при массовых прогонах (#1499)

По умолчанию сервис запускает **1 воркер** (`OCR_WORKERS=1`, `OCR_OMP_THREADS=4`, `NODUS_OCR_CPU_LIMIT=4.0`, `NODUS_OCR_MEM_LIMIT=4g`, `OCR_CONCURRENCY=1`). Внутри каждого воркера действует собственный `asyncio.Semaphore(1)` — это безопасно для повседневной работы на 32 ГБ хосте (тяжёлый PDF-скан на 220 DPI доходит до ~2.5 ГБ RSS).

Увеличение `OCR_OMP_THREADS` свыше `4` на одном воркере не ускоряет этап `Rec` RapidOCR/ONNX, поэтому для разовых массовых прогонов (миграция архивов, большой бэкфилл) ускорение даёт только запуск **2–3 параллельных воркеров**:

- закладывайте **4 P-потока CPU** и **4–5 ГБ RAM** на каждый дополнительный воркер с учётом `/tmp` в `tmpfs` и отключённого swap контейнера (рекомендуемый профиль `OCR_WORKERS=2` → `8.0` CPU / `10g` RAM; `OCR_WORKERS=3` на сервере с ≥ 12 P-потоками → `12.0` CPU / `12g` RAM, #1773);
- временные файлы загрузки (`nodus-ocr-*`) до `150 МБ` пишутся в `/tmp` на `tmpfs` (RAM, 0 байт записи на SSD), а крупные PDF `150..500 МБ` автоматически спулятся на диск в `/var/tmp` (`OCR_LARGE_TMP_DIR`); при старте мастера (`run.py`) и в фоновом свипере воркера (`app.py`) зачищаются оба каталога;
- в образ вшит `OMP_WAIT_POLICY=PASSIVE`, а `OCR_ALLOW_SPINNING=false` принудительно отключает spin-wait потоков ONNX Runtime во всех сессиях (`RapidOCR` + `RapidOrientation`), исключая 800% busy-spin под cgroup-лимитом CPU (#1899);
- синхронно поднимайте `OCR_CONCURRENCY` в `api` до того же значения (`1..4`);
- сохраняйте `oom_score_adj: 500` и пониженный вес планировщика `cpu_shares: 256` на `nodus_ocr`; **НЕ привязывайте `nodus_ocr` к E-ядрам (`OCR_CPUSET=12-19`) на гибридных CPU Intel** — на E-ядрах ONNX `ch_PP-OCRv5_det_server` деградирует в ~35× (100+ с на картинку → `504 Gateway Timeout`), тогда как `cpu_shares: 256` без жёсткого cpuset даёт ~2.5 с на P-ядрах и автоматически уступает приоритет `nodus_api`/`nodus_postgres` под нагрузкой (#1899);
- после разбора очереди обязательно возвращайте дефолт (`OCR_WORKERS=1`, `OCR_CONCURRENCY=1`, `4.0` CPU / `4g` RAM).

Пошаговая процедура переключения и отката без потери очереди BullMQ — в [docs/runbooks/ocr-boost.md](../../docs/runbooks/ocr-boost.md).

## Сборка GPU-образа (`OCR_RUNTIME=cuda`, #1654)

По умолчанию образ собирается под CPU (`OCR_RUNTIME=cpu`, дефолт для прода). Для узлов с видеокартой NVIDIA (драйвер с поддержкой CUDA 13+, `nvidia-container-toolkit`) образ собирается с аргументом `OCR_RUNTIME=cuda`:

```bash
docker build --build-arg OCR_RUNTIME=cuda -t nodus-ocr:cuda infra/ocr
```

На этапе сборки удаляется транзитивный CPU-пакет `onnxruntime`, ставится чистый `onnxruntime-gpu==1.32.0` с runtime-библиотеками CUDA 13 / cuDNN 9 (`ldconfig`) и выполняется smoke-проверка наличия `CUDAExecutionProvider`. В рантайме включайте `OCR_DEVICE=cuda` (при совместной работе с `nodus_embed` на одной 16 ГБ карте рекомендуется `OCR_WORKERS=1`; `OCR_CUDA_MEM_LIMIT_MB` оставьте `0` по умолчанию либо задавайте `>= 10240` для `det_server`).

Для `OCR_DEVICE=cuda` движок автоматически включает экономную стратегию арены (`arena_extend_strategy=kSameAsRequested`, `cudnn_conv_algo_search=HEURISTIC`) и проверяет состояние CUDA после каждого инференса через `libcudart` (`#1663`): при `CUDA failure` / OOM сервис никогда не записывает пустой текст с `200 OK`, а переводит `/health` в `503 unhealthy`, возвращает `HTTP 500` для безопасного ретрая задачи в BullMQ и через `0.5` с завершает воркер с кодом `1` (`OCR_CUDA_EXIT_ON_FAILURE=true`, `#1667`), чтобы Docker (`restart: unless-stopped` / `on-failure`) или мастер Uvicorn автоматически поднял чистый CUDA-контекст.
