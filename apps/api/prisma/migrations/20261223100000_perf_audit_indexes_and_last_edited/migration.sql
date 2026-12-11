-- Миграция аудита производительности (#1431):
-- 1. Денормализованный `conversations.last_edited_at` + backfill для отсечки `UNREAD_BUCKETS_LATERAL`.
-- 2. Перевод `messages(conversation_id, edited_at)` в частичный индекс (исключает NULL и удалённые).
-- 3. Partial keyset-индексы `tasks` и `letters` под `ORDER BY ... DESC, id DESC WHERE deleted_at IS NULL`.
-- 4. Индекс `letters(response_deadline)` и триграммные GIN-индексы под `ILIKE '%...%'` задач и писем.
-- 5. Удаление 5 подтверждённых дублирующихся индексов для снижения write amplification.

-- 1. Колонка последней правки сообщения в беседе + заполнение из истории.
ALTER TABLE "conversations"
  ADD COLUMN IF NOT EXISTS "last_edited_at" TIMESTAMPTZ;

UPDATE "conversations" c
SET "last_edited_at" = sub.max_edited_at
FROM (
  SELECT "conversation_id", MAX("edited_at") AS max_edited_at
  FROM "messages"
  WHERE "edited_at" IS NOT NULL
    AND "deleted_at" IS NULL
    AND NOT "obliterated"
  GROUP BY "conversation_id"
) sub
WHERE c."id" = sub."conversation_id"
  AND (c."last_edited_at" IS NULL OR c."last_edited_at" < sub.max_edited_at);

-- 2. Частичный индекс правок сообщений вместо полного (убирает ~98% строк с NULL).
DROP INDEX IF EXISTS "messages_conversation_id_edited_at_idx";
CREATE INDEX IF NOT EXISTS "messages_conversation_id_edited_at_partial_idx"
  ON "messages"("conversation_id", "edited_at" DESC)
  WHERE "edited_at" IS NOT NULL AND "deleted_at" IS NULL AND NOT "obliterated";

-- 3. Partial keyset-индексы для живых задач и писем (совпадают с ORDER BY ... DESC, id DESC).
CREATE INDEX IF NOT EXISTS "tasks_live_updated_id_desc_idx"
  ON "tasks"("updated_at" DESC, "id" DESC)
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "letters_live_received_id_desc_idx"
  ON "letters"("received_at" DESC, "id" DESC)
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "letters_live_registered_id_desc_idx"
  ON "letters"("registered_at" DESC, "id" DESC)
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "letters_live_sent_id_desc_idx"
  ON "letters"("sent_at" DESC, "id" DESC)
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "letters_response_deadline_idx"
  ON "letters"("response_deadline");

-- 4. Триграммные GIN-индексы для быстрого поиска подстроки ILIKE в задачах и письмах.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "tasks_title_trgm_idx"
  ON "tasks" USING GIN ("title" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "letters_subject_trgm_idx"
  ON "letters" USING GIN ("subject" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "letters_reg_number_trgm_idx"
  ON "letters" USING GIN ("reg_number" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "letters_their_number_trgm_idx"
  ON "letters" USING GIN ("their_number" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "letter_attached_refs_number_trgm_idx"
  ON "letter_attached_refs" USING GIN ("number" gin_trgm_ops);

-- 5. Удаление 5 подтверждённых дублей индексов (их префиксы уже покрыты составными/уникальными индексами).
DROP INDEX IF EXISTS "messages_conversation_id_seq_idx";
DROP INDEX IF EXISTS "events_published_at_created_at_idx";
DROP INDEX IF EXISTS "projects_type_id_idx";
DROP INDEX IF EXISTS "message_poll_options_poll_id_idx";
DROP INDEX IF EXISTS "kb_space_access_space_id_idx";
