-- Инвариант согласованности статуса архива и timestamp `archived_at` у ресурсов.
-- 1. Предварительная нормализация возможных исторических рассинхронов перед валидацией CHECK.
UPDATE "resources"
   SET "archived_at" = COALESCE("archived_at", "updated_at", NOW())
 WHERE "status" = 'archived'
   AND "archived_at" IS NULL;

UPDATE "resources"
   SET "archived_at" = NULL
 WHERE "status" <> 'archived'
   AND "archived_at" IS NOT NULL;

-- 2. Expand-only добавление ограничения (NOT VALID + VALIDATE, безопасно для живого прода).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'resources_archived_status_check'
  ) THEN
    ALTER TABLE "resources"
      ADD CONSTRAINT "resources_archived_status_check"
      CHECK (("status" = 'archived') = ("archived_at" IS NOT NULL)) NOT VALID;
  END IF;
END $$;

ALTER TABLE "resources" VALIDATE CONSTRAINT "resources_archived_status_check";
