-- Поддержка векторизации чатов через треды и временные эпизоды (#1269, дополнение ADR-0062).
--
-- Новые колонки `search_chunks`:
--   - `cluster_message_ids`: упорядоченный список ID сообщений чата, склеенных в чанк эпизода/треда
--     (для Parent–Child RRF-склейки и синхронной очистки при удалении/правке любого сообщения окна);
--   - `conversation_id` / `thread_root_id`: прямая принадлежность чанка чата беседе и треду —
--     позволяет обслуживать и очищать чанки без `JOIN search_documents` и без JSONB-скана `payload`;
--   - `has_root_context`: `true` строго у 0-го чанка треда, содержащего контекстную выдержку корня (`rootSnippet`),
--     что позволяет при правке корня синхронно удалять ровно этот 1 чанк (даже в тредах > 400 ответов) без сноса окон 1..N.
--
-- Таблица `search_chat_backfill_state`:
--   - фиксирует завершённый полный бэкфилл беседы под конкретную `embedding_model` (исключает
--     пропуск активных/прерванных бесед и повторный ре-энкью шумовых бесед в `search:embed-backfill`).
--
-- Откат (rollback note, #1269):
--   - Совместимый откат кода (expand-only): старый код не обращается к новым колонкам и таблице
--     `search_chat_backfill_state`, поэтому откат приложения безопасен без DDL; после отката кода
--     пересобрать поштучные текстовые чанки сообщений командой
--     `pnpm --filter @nodus/api search:embed-backfill -- --type=message`.
--   - Полный откат DDL (только после отката кода):
--     DROP INDEX IF EXISTS messages_conv_thread_root_idx, messages_conv_main_created_idx,
--       search_documents_msg_conv_idx, search_chunks_thread_root_idx,
--       search_chunks_chat_scope_idx, search_chunks_cluster_message_ids_gin_idx;
--     DROP TABLE IF EXISTS search_chat_backfill_state;
--     ALTER TABLE search_chunks
--       DROP COLUMN IF EXISTS has_root_context,
--       DROP COLUMN IF EXISTS thread_root_id,
--       DROP COLUMN IF EXISTS conversation_id,
--       DROP COLUMN IF EXISTS cluster_message_ids;

ALTER TABLE search_chunks
  ADD COLUMN cluster_message_ids UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN conversation_id UUID NULL,
  ADD COLUMN thread_root_id UUID NULL,
  ADD COLUMN has_root_context BOOLEAN NOT NULL DEFAULT false;

-- Переход со старых поштучных текстовых чанков сообщений на эпизодный формат:
-- удаляем устаревшие поштучные строки (`file_id IS NULL`), чтобы исключить зомби-дубли в HNSW и RRF.
DELETE FROM search_chunks
WHERE source_type = 'message'
  AND file_id IS NULL;

-- Дозаполняем `conversation_id` у существующих чанков вложений сообщений (`file_id IS NOT NULL`),
-- чтобы прямая очистка по `conversation_id` (ADR-0050) охватывала и ранние вложения.
UPDATE search_chunks sc
SET conversation_id = d.conversation_id
FROM search_documents d
WHERE sc.source_type = 'message'
  AND sc.file_id IS NOT NULL
  AND sc.conversation_id IS NULL
  AND d.source_type = 'message'
  AND d.source_id = sc.source_id
  AND d.conversation_id IS NOT NULL;

-- Partial GIN-индекс: индексируем только текстовые чанки сообщений (без пустых '{}' у БЗ/писем/PDF).
CREATE INDEX search_chunks_cluster_message_ids_gin_idx
  ON search_chunks USING gin (cluster_message_ids)
  WHERE source_type = 'message' AND file_id IS NULL;

-- Partial B-tree индекс для O(log N) выборки и очистки чанков беседы/треда без `JOIN search_documents`.
CREATE INDEX search_chunks_chat_scope_idx
  ON search_chunks (conversation_id, thread_root_id)
  WHERE source_type = 'message';

-- Partial B-tree индекс по `thread_root_id` для быстрого `BitmapOr` при синхронном удалении/правке корня треда.
CREATE INDEX search_chunks_thread_root_idx
  ON search_chunks (thread_root_id)
  WHERE source_type = 'message' AND file_id IS NULL AND thread_root_id IS NOT NULL;

-- Partial индекс на `search_documents` для быстрого отбора бесед в `search:embed-backfill`.
CREATE INDEX search_documents_msg_conv_idx
  ON search_documents (conversation_id)
  WHERE source_type = 'message' AND confidential = false AND conversation_id IS NOT NULL;

-- Partial B-tree индекс на `messages` для O(log N) выборки UTC-часа и 10-мин подбакета
-- в `fetchPivotWindowSelection` без скана всей истории беседы (#1269).
CREATE INDEX messages_conv_main_created_idx
  ON messages (conversation_id, created_at, seq)
  WHERE thread_root_id IS NULL AND deleted_at IS NULL AND NOT obliterated;

-- Partial B-tree индекс на `messages` для нативного `SELECT DISTINCT thread_root_id`
-- с курсорной пагинацией в `listThreadRootIds` без выгрузки всех ответов беседы в Node.js (#1269, I7).
CREATE INDEX messages_conv_thread_root_idx
  ON messages (conversation_id, thread_root_id)
  WHERE thread_root_id IS NOT NULL AND deleted_at IS NULL AND NOT obliterated;

-- Водяной знак завершённого полного бэкфилла беседы чата под активную модель эмбеддингов.
CREATE TABLE search_chat_backfill_state (
  conversation_id UUID PRIMARY KEY,
  embedding_model TEXT NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ANALYZE search_chunks;
ANALYZE search_documents;
ANALYZE messages;
ANALYZE search_chat_backfill_state;
