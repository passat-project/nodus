-- Частичный составной индекс для выборки последнего живого ответа в тредах канала (#1955):
-- обслуживает сортировку каналов по наблюдаемым тредам (`WATCHED_THREAD_LAST_LATERAL`,
-- `PROJECT_VISIBLE_LAST_MESSAGE_LATERAL`) и панель «Обсуждения» (`ChannelThreadsRepository`).
CREATE INDEX IF NOT EXISTS "messages_conv_thread_root_seq_alive_idx"
  ON "messages" ("conversation_id", "thread_root_id", "seq" DESC)
  WHERE "thread_root_id" IS NOT NULL AND "deleted_at" IS NULL AND NOT "obliterated";
