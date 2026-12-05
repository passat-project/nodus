# Локальный стек семантического поиска (`ai-search`, #1251, ADR-0062)

Профиль `ai-search` поднимает два полностью локальных контейнера `llama-server` в изолированной внутренней сети `nodus_internal` (без выхода в интернет и без публикации портов наружу):

| Сервис   | Контейнер      | Порт   | Модель по умолчанию              | Формат / Лицензия                      | VRAM     | Обязательные флаги                                              |
| -------- | -------------- | ------ | -------------------------------- | -------------------------------------- | -------- | --------------------------------------------------------------- |
| `embed`  | `nodus_embed`  | `8081` | `Qwen3-Embedding-4B-Q4_K_M.gguf` | Matryoshka `1024d`, Apache 2.0         | ~2,8 ГБ  | `--embedding --pooling last --ctx-size 2048 --ubatch-size 2048` |
| `rerank` | `nodus_rerank` | `8082` | `bge-reranker-v2-m3-Q8_0.gguf`   | Encoder-only cross-encoder, Apache 2.0 | ~0,85 ГБ | `--reranking --pooling rank --ctx-size 2048`                    |

## Бюджет VRAM (прод GTX 1660 Ti, 6 ГБ VRAM)

- `nodus_stt` (GigaAM v3 CTC): ~1,2 ГБ (выгружается через 10 мин простоя)
- `nodus_embed` (Qwen3-Embedding-4B Q4_K_M): ~2,8 ГБ
- `nodus_rerank` (BAAI/bge-reranker-v2-m3 Q8_0): ~0,85 ГБ
- **Итого в пике:** ~4,85 ГБ ≤ 6,0 ГБ (запас > 1,1 ГБ).

При нехватке VRAM доступен резервный лёгкий профиль эмбеддингов через `.env`:
`EMBEDDING_GGUF_FILE=Qwen3-Embedding-0.6B-Q8_0.gguf` (`EMBEDDING_MODEL=Qwen3-Embedding-0.6B-Q8_0`, тоже `1024d`, ~0,85 ГБ VRAM) или CPU-образ `AI_SEARCH_IMAGE=ghcr.io/ggml-org/llama.cpp:server@sha256:6b0fd6310fcc703a1a28159848a4c34f4342b739c0bbe3d6ad681ed9b561faca`.

## Первичная загрузка весов в том `nodus_ai_models`

Оба контейнера монтируют том `nodus_ai_models:/models:ro` и не имеют выхода в интернет (I11). Перед первым запуском профиля `ai-search` поместите GGUF-файлы в том `nodus_ai_models`:

1. `Qwen3-Embedding-4B-Q4_K_M.gguf` (репозиторий `Qwen/Qwen3-Embedding-4B-GGUF`)
2. `bge-reranker-v2-m3-Q8_0.gguf` (квантизация `BAAI/bge-reranker-v2-m3` в GGUF Q8_0)

После копирования включите в `.env`:

```env
COMPOSE_PROFILES=office,tunnel,ai-stt,ai-ocr,ai-search
SEARCH_SEMANTIC_ENABLED=true
```

> На проде рекомендуется задать случайные Bearer-ключи длиной не менее 16 символов (`EMBEDDING_API_KEY` и `RERANKER_API_KEY`) — `llama-server` проверит заголовок `Authorization: Bearer ...` даже внутри изолированной сети `nodus_internal`.

и запустите первичный бэкфилл векторов:

```bash
pnpm --filter @nodus/api search:embed-backfill
```
