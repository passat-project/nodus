-- Голосовые сообщения в чате (#1172):
-- 1) Поля волны и задела под будущую транскрибацию (I13) в message_attachments;
-- 2) Таблица личных отметок прослушивания message_voice_listens (expand-only).

ALTER TABLE "message_attachments"
  ADD COLUMN IF NOT EXISTS "waveform" JSONB,
  ADD COLUMN IF NOT EXISTS "transcript_status" TEXT,
  ADD COLUMN IF NOT EXISTS "transcript_text" TEXT;

CREATE TABLE IF NOT EXISTS "message_voice_listens" (
  "message_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "listened_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "message_voice_listens_pkey" PRIMARY KEY ("message_id", "user_id"),
  CONSTRAINT "message_voice_listens_message_id_fkey"
    FOREIGN KEY ("message_id") REFERENCES "messages"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "message_voice_listens_user_id_idx"
  ON "message_voice_listens"("user_id");
