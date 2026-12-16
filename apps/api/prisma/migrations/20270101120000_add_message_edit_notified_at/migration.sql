-- Expand-only миграция (#1624): разделение визуальной правки (`edited_at`)
-- и осознанной правки с уведомлением прочитавших (`edit_notified_at`).
-- Backfill намеренно отсутствует: старые правки до релиза не должны
-- зажигать непрочитанные счётчики и сбрасывать галочки на проде.

ALTER TABLE "messages"
  ADD COLUMN IF NOT EXISTS "edit_notified_at" TIMESTAMPTZ;

ALTER TABLE "conversations"
  ADD COLUMN IF NOT EXISTS "last_edit_notified_at" TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS "messages_conversation_id_edit_notified_at_partial_idx"
  ON "messages" ("conversation_id", "edit_notified_at")
  WHERE "edit_notified_at" IS NOT NULL AND "deleted_at" IS NULL AND NOT "obliterated";
