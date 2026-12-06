-- Волна Б5–Б6 (#437, #438, ADR-0026, ADR-0042):
-- 1. Смысл действия без смены статуса (`workflow_actions.intent`: 'service' по
--    умолчанию, чтобы вспомогательные кнопки вроде «+ Поручение» не делали
--    сотрудника должником; 'action' — ставит запись в «Мои действия»).
-- 2. Проекция держателей «Моих действий» у задач (`task_action_holders`,
--    зеркало `letter_action_holders`).
-- 3. Бэкфилл `typeId` в `search_documents.payload` для задач — чтобы
--    ограниченная видимость задач по типу (#437) работала в поиске сразу,
--    без ручной переиндексации.
-- Expand-only: существующие таблицы не удаляются и не ломаются.

ALTER TABLE "workflow_actions"
    ADD COLUMN "intent" TEXT NOT NULL DEFAULT 'service';

ALTER TABLE "workflow_actions"
    ADD CONSTRAINT "workflow_actions_intent_values_check"
    CHECK ("intent" IN ('action', 'service'));

CREATE TABLE "task_action_holders" (
    "task_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_action_holders_pkey" PRIMARY KEY ("task_id", "user_id")
);

-- Счётчик на значке «Задачи» и выборка «Моих действий» — по сотруднику.
CREATE INDEX "task_action_holders_user_id_task_id_idx"
    ON "task_action_holders"("user_id", "task_id");

-- Сотрудник — plain UUID без FK (I3, как у участников задачи и писем).
ALTER TABLE "task_action_holders"
    ADD CONSTRAINT "task_action_holders_task_id_fkey"
    FOREIGN KEY ("task_id") REFERENCES "tasks"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- Заполняем `payload.typeId` у уже проиндексированных задач для pre-filter
-- видимости задач по типу (#437, ADR-0052). Идемпотентно.
UPDATE "search_documents" sd
SET "payload" = jsonb_set(
    COALESCE(sd."payload", '{}'::jsonb),
    '{typeId}',
    to_jsonb(t."type_id"::text),
    true
)
FROM "tasks" t
WHERE sd."source_type" = 'task'
  AND sd."source_id" = t."id"
  AND (sd."payload"->>'typeId') IS DISTINCT FROM t."type_id"::text;
