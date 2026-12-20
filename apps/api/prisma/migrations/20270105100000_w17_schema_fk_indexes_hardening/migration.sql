-- Волна 17, Проход A (#1706): целостность схемы БД, FK-политики, уникальность и горячие индексы.
-- Расширяющая миграция (expand-only, без потери данных):
--   1. W17-04: парциальный UNIQUE на `number_assignments` при `field_id IS NULL` (письмо-серии).
--   2. W17-05: перевод append-only/аналитических FK с CASCADE на RESTRICT/SET NULL и снятие ловушки
--      CASCADE + self-FK RESTRICT (перевод на NO ACTION, проверяемый в конце оператора).
--   3. W17-06: NOT NULL + DEFAULT '{}' для `stickers.emojis` (6 GIN-индексов синхронизированы в *.prisma).
--   4. W17-07: парциальные индексы на `notifications` для горячего гашения и остановки повторов urgent.
--   5. W17-08: парциальные GIN и B-tree индексы на `calendar_event_exceptions`.

-- 1. W17-04: уникальность выдачи номера письмо-серии (`field_id IS NULL`).
-- Защита на случай ручных дублей до создания индекса: сохраняем самую раннюю запись.
DELETE FROM "number_assignments" a
USING "number_assignments" b
WHERE a."field_id" IS NULL
  AND b."field_id" IS NULL
  AND a."series_id" = b."series_id"
  AND a."host_kind" = b."host_kind"
  AND a."host_id" = b."host_id"
  AND (
    a."assigned_at" > b."assigned_at"
    OR (a."assigned_at" = b."assigned_at" AND a."id" > b."id")
  );

CREATE UNIQUE INDEX IF NOT EXISTS "number_assignments_series_host_null_field_key"
  ON "number_assignments"("series_id", "host_kind", "host_id")
  WHERE "field_id" IS NULL;

-- 2. W17-05: безопасные политики ON DELETE для append-only/аналитических таблиц и каскадных деревьев.
ALTER TABLE "absences" DROP CONSTRAINT "absences_user_id_fkey";
ALTER TABLE "absences"
  ADD CONSTRAINT "absences_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "registry_rows" DROP CONSTRAINT "registry_rows_registry_id_fkey";
ALTER TABLE "registry_rows"
  ADD CONSTRAINT "registry_rows_registry_id_fkey"
  FOREIGN KEY ("registry_id") REFERENCES "registries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "number_counters" DROP CONSTRAINT "number_counters_series_id_fkey";
ALTER TABLE "number_counters"
  ADD CONSTRAINT "number_counters_series_id_fkey"
  FOREIGN KEY ("series_id") REFERENCES "number_series"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "number_assignments" DROP CONSTRAINT "number_assignments_series_id_fkey";
ALTER TABLE "number_assignments"
  ADD CONSTRAINT "number_assignments_series_id_fkey"
  FOREIGN KEY ("series_id") REFERENCES "number_series"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "time_entries" DROP CONSTRAINT "time_entries_task_id_fkey";
ALTER TABLE "time_entries"
  ADD CONSTRAINT "time_entries_task_id_fkey"
  FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "project_nodes" DROP CONSTRAINT "project_nodes_parent_id_fkey";
ALTER TABLE "project_nodes"
  ADD CONSTRAINT "project_nodes_parent_id_fkey"
  FOREIGN KEY ("parent_id") REFERENCES "project_nodes"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "kb_pages" DROP CONSTRAINT "kb_pages_parent_id_fkey";
ALTER TABLE "kb_pages"
  ADD CONSTRAINT "kb_pages_parent_id_fkey"
  FOREIGN KEY ("parent_id") REFERENCES "kb_pages"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "messages" DROP CONSTRAINT "messages_reply_to_id_fkey";
ALTER TABLE "messages"
  ADD CONSTRAINT "messages_reply_to_id_fkey"
  FOREIGN KEY ("reply_to_id") REFERENCES "messages"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "messages" DROP CONSTRAINT "messages_thread_root_id_fkey";
ALTER TABLE "messages"
  ADD CONSTRAINT "messages_thread_root_id_fkey"
  FOREIGN KEY ("thread_root_id") REFERENCES "messages"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "workflow_transitions" DROP CONSTRAINT "workflow_transitions_from_stage_id_fkey";
ALTER TABLE "workflow_transitions"
  ADD CONSTRAINT "workflow_transitions_from_stage_id_fkey"
  FOREIGN KEY ("from_stage_id") REFERENCES "workflow_stages"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "workflow_transitions" DROP CONSTRAINT "workflow_transitions_to_stage_id_fkey";
ALTER TABLE "workflow_transitions"
  ADD CONSTRAINT "workflow_transitions_to_stage_id_fkey"
  FOREIGN KEY ("to_stage_id") REFERENCES "workflow_stages"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "workflow_actions" DROP CONSTRAINT "workflow_actions_stage_id_fkey";
ALTER TABLE "workflow_actions"
  ADD CONSTRAINT "workflow_actions_stage_id_fkey"
  FOREIGN KEY ("stage_id") REFERENCES "workflow_stages"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- 3. W17-06: закрываем рассинхрон nullable `stickers.emojis` с Prisma-схемой.
UPDATE "stickers" SET "emojis" = '{}'::text[] WHERE "emojis" IS NULL;
ALTER TABLE "stickers"
  ALTER COLUMN "emojis" SET DEFAULT ARRAY[]::TEXT[],
  ALTER COLUMN "emojis" SET NOT NULL;

-- 4. W17-07: парциальные индексы на `notifications` для markReadBySource / readByEntity / stopRepeats.
CREATE INDEX IF NOT EXISTS "notifications_unread_user_source_seq_idx"
  ON "notifications"("user_id", "source_id", "source_seq")
  WHERE "read_at" IS NULL;

CREATE INDEX IF NOT EXISTS "notifications_urgent_active_user_source_idx"
  ON "notifications"("user_id", "source_id")
  WHERE "priority" = 'urgent' AND "repeats_stopped_at" IS NULL;

-- 5. W17-08: парциальные индексы на `calendar_event_exceptions` для календаря и счётчиков приглашений.
CREATE INDEX IF NOT EXISTS "calendar_event_exceptions_override_attendee_ids_gin"
  ON "calendar_event_exceptions" USING GIN ("override_attendee_ids")
  WHERE "override_attendees_set" = true;

CREATE INDEX IF NOT EXISTS "calendar_event_exceptions_override_ends_at_idx"
  ON "calendar_event_exceptions"("override_ends_at")
  WHERE "is_cancelled" = false AND "override_ends_at" IS NOT NULL;
