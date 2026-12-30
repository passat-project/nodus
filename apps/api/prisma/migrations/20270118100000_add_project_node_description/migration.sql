-- Системное поле описания папки структуры проекта (#2068, expand-only).
ALTER TABLE "project_nodes" ADD COLUMN "description" TEXT NOT NULL DEFAULT '';
