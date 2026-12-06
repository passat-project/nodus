# ADR-0062. Локальный стек семантического поиска (Qwen3-Embedding-4B + bge-reranker-v2-m3 + pgvector)

- **Статус:** Принят (согласовано владельцем 05.12.2026)
- **Дата:** 2026-12-05
- **Замещает:** [ADR-0032](0032-cloud-semantic-search-exception.md) (облачный контур переводится из режима по умолчанию в необязательный внешний адаптер за портами I13)
- **Контекст:** Эпик #1249 («Поисковое ядро Nodus 2.0»), #1251, #1252, #1209 (RAG Базы знаний), ADR-0050, ADR-0052, инвариант I11 (`self-hosted, zero cloud`).

## Контекст

При принятии ADR-0032 предполагалось, что локальный смысловой поиск потребует ~48 ГБ VRAM. Современные компактные модели в квантизации GGUF с поддержкой Matryoshka (`Qwen3-Embedding-4B Q4_K_M`, `1024d`, Apache 2.0) и компактный encoder-only кросс-энкодер (`BAAI/bge-reranker-v2-m3 Q8_0`, Apache 2.0) укладываются в **~3,65 ГБ VRAM** суммарно и штатно помещаются на уже существующую продовую видеокарту `GTX 1660 Ti (6 ГБ VRAM)` рядом с `nodus_stt` (~1,2 ГБ, автовыгрузка по простою).

Кроме того, переход на `pgvector` с единой таблицей `search_chunks` позволяет использовать один векторный индекс для `Ctrl+K`, БЗ (#1209) и ИИ-ассистента (#889) без дублирования данных и без отправки корпоративной переписки во внешние облака.

## Решение

1. **100% локальный контур по умолчанию (восстановление I11 для поиска):**
   - Два контейнера `llama-server` (`ghcr.io/ggml-org/llama.cpp:server-cuda`, закреплён по digest) под профилем `ai-search` в изолированной сети `nodus_internal` без выхода в интернет:
     - `nodus_embed`: `Qwen3-Embedding-4B-Q4_K_M.gguf` (Matryoshka `1024d`, флаги `--embedding --pooling last --ctx-size 2048 --ubatch-size 2048`, `Instruct:` префикс применяется **только на поисковых запросах**, не на документах). Резервный лёгкий профиль через `.env` — `Qwen3-Embedding-0.6B-Q8_0.gguf` (`1024d`, ~0,85 ГБ VRAM) или CPU-образ `:server`.
     - `nodus_rerank`: настоящий `encoder-only` кросс-энкодер `BAAI/bge-reranker-v2-m3` (`Q8_0`, Apache 2.0, `--reranking --pooling rank --ctx-size 2048`, `/v1/rerank`, `sigmoid`-калибровка логитов в `0..1`). Decoder-only реранкеры (`Qwen3-Reranker`) и некоммерческие модели (`jina-reranker-v2`) не используются.
2. **Порты расширения (I13):** `EMBEDDING_PROVIDER` (`EmbeddingProvider`) и `RERANKER_PROVIDER` (`RerankerProvider`) в `apps/api/src/core/ports/`. При `SEARCH_SEMANTIC_ENABLED=false` регистрируются `Noop`-провайдеры, и портал полностью работает в мгновенном FTS-режиме без GPU. При необходимости внешний OpenAI-совместимый/rerank эндпоинт по-прежнему может быть подключён через те же порты без изменения доменного кода.
3. **PostgreSQL 18 + `pgvector` v0.8.7 на Alpine (zero-downtime):**
   - Собственный multi-stage образ `infra/postgres/Dockerfile` поверх `postgres:18-alpine` (musl) собирает `pgvector v0.8.7` с сохранением бинарной совместимости тома `nodus_pgdata` (без смены коллаций musl → glibc и риска порчи B-tree индексов на проде). В CI (чистая tmpfs-БД) используется официальный `pgvector/pgvector:0.8.7-pg18`.
4. **Единая таблица `search_chunks` (обновлено #1264, 06.12.2026):** `halfvec(1024)` (float16, 3 узла на 8-КБ страницу вместо 1 у `vector(1024)` — ~3× экономия HNSW RAM и ~2× диска при дельте Recall < 0,2%, перекрываемой реранкером), глобальный HNSW `halfvec_cosine_ops (m=16, ef_construction=64)` + отдельный partial HNSW-индекс для `source_type = 'kb_page'`, итеративное сканирование `hnsw.iterative_scan = relaxed_order`, `hnsw.ef_search = 100`, `hnsw.max_scan_tuples = 60000`. Конфиденциальные письма и задачи (ADR-0050) строго исключены из `search_chunks` и немедленно очищаются при смене флага `confidential = true` или удалении.
5. **Эпизоды и треды чата (обновлено #1269, 06.12.2026):** текстовые сообщения чата не векторизуются поштучно — вместо этого они объединяются в треды (`threadRootId !== null`, якорь окна = первый ответ окна, корень включается только в контекст 0-го окна и не попадает в `cluster_message_ids`) и детерминированные временные эпизоды основной ленты (разрыв по паузе > 12 мин или смене 1-часового UTC-бакета — границы инвариантны к началу окна, окна ≤ 850 знаков с перекрытием на 1 реплику, шум < 60 знаков полезного текста после `stripMentionTokens` и нормализации пробелов не векторизуется и остаётся в FTS). Новые сообщения дебаунсятся в BullMQ на 2 мин (`CHAT_EMBED_DEBOUNCE_MS = 120_000`; `changeDelay` при необходимости ускоряет ожидающий хвост), правки/удаления/транскрибация голосовых — синхронная очистка устаревшего чанка + пересборка окна отдельным `pivot`-джобом за 5 с. В `search_chunks` добавлены `cluster_message_ids` (partial GIN), `conversation_id` и `thread_root_id` (partial B-tree) для обслуживания и очистки ADR-0050 без `JOIN search_documents`, а запись защищена атомарным DB-замком `WHERE EXISTS (search_documents.confidential = false)`. Для `GTX 1660 Ti (6 ГБ VRAM)` + `Linux cgroup v2` по умолчанию `STT_DEVICE=cpu` (0 МБ VRAM), `NODUS_EMBED_MEM_LIMIT=4g`, `NODUS_RERANK_MEM_LIMIT=2g`, а `HttpOpenAiEmbeddingProvider` динамически ограничивает батч до 1 200 знаков с fallback `2 → 1` и усечением сверхплотных смет/OCR.

## Альтернативы

| Альтернатива | Почему отклонена |
|---|---|
| Облачные эмбеддинги/реранкер по умолчанию (ADR-0032) | Утечка корпоративных данных за периметр, зависимость от внешнего API и биллинга (I11) |
| Перевод прода на Debian `pgvector/pgvector:0.8.7-pg18` | Смена `musl → glibc` на живом томе `nodus_pgdata` меняет порядок сортировки `en_US.utf8` и требует простоя с полным `REINDEX` |
| `Qwen3-Reranker` (decoder-only) или `jina-reranker-v2` | Медленный decoder-only инференс в `llama-server` / некоммерческая лицензия CC-BY-NC |

## Последствия

**Проще:** единый локальный векторный контур без облачных ключей и утечек, нулевые текущие расходы на API поиска, общая база чанков для `Ctrl+K`, БЗ и ИИ-ассистента, zero-downtime обновление PostgreSQL на проде.
**Сложнее:** первичное размещение GGUF-файлов в томе `nodus_ai_models` при включении профиля `ai-search`, добавление образа `nodus-postgres` в матрицу релизных сборок `.github/workflows/images.yml`.
