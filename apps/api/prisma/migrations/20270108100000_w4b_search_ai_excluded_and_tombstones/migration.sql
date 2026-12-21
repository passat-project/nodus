-- Миграция PR 4B (#1709): расширение поисковой проекции флагом исключения из ИИ/векторизации
-- (`ai_excluded`) и таблицей tombstones (`search_tombstones`) для защиты от воскрешения удалённых строк.
-- Строго expand-only: существующие данные и колонки не удаляются.

ALTER TABLE "search_documents"
  ADD COLUMN IF NOT EXISTS "ai_excluded" BOOLEAN NOT NULL DEFAULT false;

-- Идемпотентный бэкфилл: сущности секретных проектов исключаются из ИИ/векторизации;
-- для `task` и `letter` флаг `confidential` не перегружается, чтобы участники видели их в `mode=instant`.
UPDATE "search_documents" AS d
SET "ai_excluded" = true
FROM "projects" AS p
WHERE d."project_id" = p."id"
  AND p."visibility" = 'secret'
  AND d."source_type" IN ('task', 'letter')
  AND d."ai_excluded" = false;

UPDATE "search_documents" AS d
SET "confidential" = true,
    "ai_excluded" = true
FROM "projects" AS p
WHERE d."project_id" = p."id"
  AND p."visibility" = 'secret'
  AND d."source_type" IN ('kb_page', 'project_node', 'project')
  AND (d."confidential" = false OR d."ai_excluded" = false);

UPDATE "search_documents" AS d
SET "confidential" = true,
    "ai_excluded" = true,
    "project_id" = COALESCE(d."project_id", c."project_id")
FROM "conversations" AS c
JOIN "projects" AS p ON p."id" = c."project_id"
WHERE d."source_type" = 'message'
  AND d."conversation_id" = c."id"
  AND p."visibility" = 'secret'
  AND (d."confidential" = false OR d."ai_excluded" = false OR d."project_id" IS NULL);

-- Синхронизируем инвариант `confidential = true => ai_excluded = true` для всех исторических строк.
UPDATE "search_documents"
SET "ai_excluded" = true
WHERE "confidential" = true
  AND "ai_excluded" = false;

-- Очистка векторных чанков для всех документов, исключённых из ИИ или конфиденциальных (ADR-0050).
DELETE FROM "search_chunks" AS sc
USING "search_documents" AS d
WHERE sc."source_type" = d."source_type"
  AND sc."source_id" = d."source_id"
  AND (d."confidential" = true OR d."ai_excluded" = true);

-- Очистка возможных остаточных чанков и водяных знаков бэкфилла бесед секретных проектов.
DELETE FROM "search_chunks" AS sc
USING "conversations" AS c
JOIN "projects" AS p ON p."id" = c."project_id"
WHERE sc."source_type" = 'message'
  AND sc."conversation_id" = c."id"
  AND p."visibility" = 'secret';

DELETE FROM "search_chat_backfill_state" AS s
USING "conversations" AS c
JOIN "projects" AS p ON p."id" = c."project_id"
WHERE s."conversation_id" = c."id"
  AND p."visibility" = 'secret';

-- Таблица надгробий (tombstones) с TTL-очисткой для защиты от воскрешения удалённых документов при гонке с reindex.
CREATE TABLE IF NOT EXISTS "search_tombstones" (
  "source_type" TEXT NOT NULL,
  "source_id" UUID NOT NULL,
  "deleted_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "search_tombstones_pkey" PRIMARY KEY ("source_type", "source_id")
);

CREATE INDEX IF NOT EXISTS "search_tombstones_deleted_at_idx"
  ON "search_tombstones" ("deleted_at");
