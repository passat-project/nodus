-- Пространство проекта в мессенджере (#456, Р1):
-- 1. Расширение conversations: node_id (ленивые чаты папок project_node, plain UUID, I3),
--    entity_closed (автоскрытие завершённых проектов/задач/писем при 0 непрочитанных).
-- 2. Расширение conversation_members: following (подписка на счётчики папки project_node).
-- 3. Частичные уникальные индексы project_chat и project_node + составной индекс (project_id, type).
-- 4. Идемпотентный backfill project_id и entity_closed для существующих бесед.

ALTER TABLE "conversations"
  ADD COLUMN IF NOT EXISTS "node_id" UUID,
  ADD COLUMN IF NOT EXISTS "entity_closed" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "conversation_members"
  ADD COLUMN IF NOT EXISTS "following" BOOLEAN NOT NULL DEFAULT true;

-- Одна беседа «Общий чат проекта» на проект (аналогично project_channel).
CREATE UNIQUE INDEX IF NOT EXISTS "conversations_project_chat_unique_key"
  ON "conversations" ("project_id")
  WHERE "type" = 'project_chat' AND "project_id" IS NOT NULL;

-- Один чат папки на узел структуры проекта (защита гонки ленивого создания).
CREATE UNIQUE INDEX IF NOT EXISTS "conversations_project_node_unique_key"
  ON "conversations" ("node_id")
  WHERE "type" = 'project_node' AND "node_id" IS NOT NULL;

-- Составной индекс для быстрых выборок «Ленты», вкладки «Проекты» и дедуп-счётчиков.
CREATE INDEX IF NOT EXISTS "conversations_project_id_type_idx"
  ON "conversations" ("project_id", "type");

-- Идемпотентный backfill: синхронизируем project_id и entity_closed для чатов задач.
UPDATE "conversations" c
SET
  "project_id" = t."project_id",
  "entity_closed" = (t."deleted_at" IS NOT NULL OR t."system_state" = 'closed')
FROM "tasks" t
WHERE c."type" = 'task' AND c."task_id" = t."id";

-- Чаты задач-сирот (строка задачи удалена физически) помечаем закрытыми.
UPDATE "conversations" c
SET "entity_closed" = true
WHERE c."type" = 'task'
  AND c."task_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "tasks" t WHERE t."id" = c."task_id");

-- Идемпотентный backfill: синхронизируем project_id и entity_closed для чатов писем.
UPDATE "conversations" c
SET
  "project_id" = l."project_id",
  "entity_closed" = (l."deleted_at" IS NOT NULL OR l."system_state" = 'closed')
FROM "letters" l
WHERE c."type" = 'letter' AND c."letter_id" = l."id";

-- Чаты писем-сирот помечаем закрытыми.
UPDATE "conversations" c
SET "entity_closed" = true
WHERE c."type" = 'letter'
  AND c."letter_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "letters" l WHERE l."id" = c."letter_id");

-- Идемпотентный backfill: entity_closed для проектных каналов, чатов и папок.
UPDATE "conversations" c
SET "entity_closed" = (
  p."archived_at" IS NOT NULL
  OR p."system_state" = 'closed'
  OR p."status" IN ('completed', 'archived')
)
FROM "projects" p
WHERE c."type" IN ('project_channel', 'project_chat', 'project_node')
  AND c."project_id" = p."id";

-- Проектные беседы-сироты (проект удалён физически) помечаем закрытыми.
UPDATE "conversations" c
SET "entity_closed" = true
WHERE c."type" IN ('project_channel', 'project_chat', 'project_node')
  AND c."project_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "projects" p WHERE p."id" = c."project_id");
