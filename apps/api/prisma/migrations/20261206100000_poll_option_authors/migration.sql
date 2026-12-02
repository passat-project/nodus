-- Свои варианты ответов (#1121): кто добавил вариант после создания опроса.
ALTER TABLE "message_poll_options" ADD COLUMN "created_by_id" UUID;

CREATE INDEX "message_poll_options_poll_id_created_by_id_idx"
  ON "message_poll_options"("poll_id", "created_by_id");
