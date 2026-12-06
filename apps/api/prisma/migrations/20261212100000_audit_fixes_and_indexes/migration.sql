-- Предрелизный аудит `epic/377-core` (2026-12-04):
-- 1. DATA-20: расширение CHECK `record_origins_source_kind_check` на `'registry_row'`
--    (создание задачи правилом реестра иначе падает с 23514 check_violation).
-- 2. DATA-21: идемпотентный бэкфилл `payload.draft` у старых исходящих писем в
--    `search_documents` (закрывает утечку черновиков в поиске).
-- 3. S2C-11: идемпотентный бэкфилл `workflow_actions.intent = 'action'` для
--    пользовательских действий с решающими (`decider_in`), созданных до #438.
-- 4. PERF-05: недостающие индексы для 10 000+ записей (письма по проекту,
--    редактированные сообщения чата, решения задач `transition_records`,
--    завершённые задачи для BI-трендов Главной).
-- Expand-only: никаких разрушающих изменений; безопасно на живой БД прода.

-- 1. DATA-20: источник `registry_row` в `record_origins`.
ALTER TABLE "record_origins" DROP CONSTRAINT "record_origins_source_kind_check";
ALTER TABLE "record_origins"
    ADD CONSTRAINT "record_origins_source_kind_check"
    CHECK ("source_kind" IN ('task', 'letter', 'project', 'node', 'registry_row'));

-- 2. DATA-21: бэкфилл `draft` для всех существующих исходящих писем в индексе поиска.
UPDATE "search_documents" sd
SET "payload" = jsonb_set(
    COALESCE(sd."payload", '{}'::jsonb),
    '{draft}',
    to_jsonb(l."system_state" = 'backlog'),
    true
)
FROM "letters" l
WHERE sd."source_type" = 'letter'
  AND sd."source_id" = l."id"
  AND l."direction" = 'outgoing'
  AND (sd."payload"->>'draft') IS NULL;

-- 3. S2C-11: пользовательские действия с `decider_in` получают `intent = 'action'`.
UPDATE "workflow_actions"
SET "intent" = 'action'
WHERE "code" IS NULL
  AND "archived_at" IS NULL
  AND "intent" = 'service'
  AND jsonb_typeof("rules"->'conditions') = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements("rules"->'conditions') elem
    WHERE elem->>'kind' = 'decider_in'
  );

-- 4. PERF-05: индексы под 10 000+ записей (зеркально `schema.prisma`).
CREATE INDEX "letters_project_id_idx" ON "letters"("project_id");
CREATE INDEX "messages_conversation_id_edited_at_idx" ON "messages"("conversation_id", "edited_at" DESC);
CREATE INDEX "transition_records_decided_idx" ON "transition_records"("entity_kind", "entity_id", "actor_id", "created_at" DESC, "id" DESC);
CREATE INDEX "tasks_completed_at_idx" ON "tasks"("completed_at" DESC);
