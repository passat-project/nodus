-- Сквозная медиа-галерея чата (#1465): денормализация неизменяемых conversation_id
-- и message_seq на message_attachments + бэкфилл + частичный индекс для O(log N)
-- двунаправленной выборки фото и видео по беседе.

ALTER TABLE "message_attachments"
  ADD COLUMN IF NOT EXISTS "conversation_id" UUID,
  ADD COLUMN IF NOT EXISTS "message_seq" BIGINT;

UPDATE "message_attachments" ma
SET "conversation_id" = m."conversation_id",
    "message_seq" = m."seq"
FROM "messages" m
WHERE ma."message_id" = m."id"
  AND (ma."conversation_id" IS NULL OR ma."message_seq" IS NULL);

CREATE INDEX IF NOT EXISTS "message_attachments_conv_media_seq_order_idx"
  ON "message_attachments"("conversation_id", "message_seq", "sort_order")
  WHERE "message_id" IS NOT NULL
    AND "conversation_id" IS NOT NULL
    AND "message_seq" IS NOT NULL
    AND ("kind" = 'image' OR "kind" = 'video' OR ("kind" = 'file' AND "mime" LIKE 'video/%'));
