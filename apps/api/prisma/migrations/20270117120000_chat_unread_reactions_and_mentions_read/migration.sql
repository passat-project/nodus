-- #1845: Непросмотренные реакции на мои сообщения и сброс упоминаний без сдвига курсора чтения.

ALTER TABLE "conversation_members"
  ADD COLUMN IF NOT EXISTS "mentions_read_seq" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE "thread_participants"
  ADD COLUMN IF NOT EXISTS "mentions_read_seq" BIGINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "unread_message_reactions" (
  "id" UUID NOT NULL,
  "conversation_id" UUID NOT NULL,
  "message_id" UUID NOT NULL,
  "thread_root_id" UUID,
  "recipient_id" UUID NOT NULL,
  "reactor_id" UUID NOT NULL,
  "emoji" TEXT NOT NULL,
  "message_seq" BIGINT NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "unread_message_reactions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "unread_message_reactions_conversation_id_fkey"
    FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "unread_message_reactions_message_id_fkey"
    FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "unread_message_reactions_message_id_reactor_id_emoji_key"
  ON "unread_message_reactions"("message_id", "reactor_id", "emoji");

CREATE INDEX IF NOT EXISTS "unread_message_reactions_recipient_id_conversation_id_message_seq_idx"
  ON "unread_message_reactions"("recipient_id", "conversation_id", "message_seq");

CREATE INDEX IF NOT EXISTS "unread_message_reactions_conversation_id_recipient_id_thread_root_id_idx"
  ON "unread_message_reactions"("conversation_id", "recipient_id", "thread_root_id");
