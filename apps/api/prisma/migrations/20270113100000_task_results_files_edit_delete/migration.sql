-- Expand-only миграция (#1848): прямые файлы, редактирование и мягкое удаление итогов задачи
-- + область привязки (`card` / `result`) в `task_attachments`.
ALTER TABLE "task_results"
  ADD COLUMN "file_ids" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "updated_at" TIMESTAMPTZ,
  ADD COLUMN "deleted_at" TIMESTAMPTZ;

ALTER TABLE "task_attachments"
  ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'card';
